import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { WorkflowError } from '../retry/errors';

/**
 * wait_event action (Stream A).
 *
 * Parks the run waiting on an external event delivered through the signal bus.
 * Creates a wait token and `await`s a matching signal up to `timeoutSec`.
 *
 * Params:
 *   eventKey:    string (required)  what we're waiting on (e.g. "review.approved:" + ctx.runId)
 *   timeoutSec:  integer            default 300, max 24h (86_400)
 *
 * Outputs:
 *   matched:   boolean
 *   payload:   any            payload that came with the resolving event
 *   waitedMs:  number
 *
 * Failure modes:
 *   - timeout              → raises typed `wait_timeout`
 *   - external cancel      → raises typed `canceled`
 */
@Injectable()
export class WaitEventAction implements WorkflowAction {
  type = 'wait_event' as const;
  description = '等待外部事件信号(创建 wait_token,run 进入 waiting 状态)';
  avgDurationSec = 30;
  paramsSchema = {
    eventKey:   { type: 'string', required: true, description: '事件 key,POST /signals/event 的 eventKey 必须匹配' },
    timeoutSec: { type: 'integer', description: '最长等待秒数,默认 300,上限 86400' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    ctx.signal?.throwIfAborted();
    const services = ctx.services ?? {};
    const bus = services.signalBus;
    const prisma = services.prisma;
    if (!bus || !prisma) {
      throw new WorkflowError('internal', 'wait_event: signal-bus / prisma not wired');
    }
    const eventKey = String(params.eventKey ?? '');
    if (!eventKey) throw new WorkflowError('validation', 'wait_event.eventKey required');

    const requestedTimeout = Number(params.timeoutSec ?? 300);
    if (!Number.isFinite(requestedTimeout) || requestedTimeout < 1) throw new WorkflowError('validation', 'wait_event.timeoutSec must be positive');
    const timeoutSec = Math.min(requestedTimeout, 24 * 60 * 60);
    const expiresAt = new Date(Date.now() + timeoutSec * 1000);

    // Mark the run as waiting (visible in UI) + insert the wait token.
    const token = await bus.createWaitToken({
      tenantId: ctx.tenantId,
      runId: ctx.runId,
      nodeId: ctx.nodeId,
      tokenKey: eventKey,
      expiresAt,
    });
    const t0 = Date.now();
    let resolution: any = { timeout: true };
    try {
      ctx.signal?.throwIfAborted();
      const waiting = await prisma.workflowRun.updateMany({
        where: { id: ctx.runId, status: { in: ['running', 'waiting'] } },
        data: { status: 'waiting', waitingUntil: expiresAt },
      });
      if (!waiting.count) throw new WorkflowError('canceled', 'workflow is no longer active');
      ctx.signal?.throwIfAborted();
      const sig = await bus.waitFor(
        ctx.runId,
        ['event', 'cancel'],
        timeoutSec * 1000,
        eventKey, // event-key match for event signals; cancel still matches
        ctx.signal,
        token.createdAt,
      );
      const waitedMs = Date.now() - t0;
      if (sig.kind === 'cancel') {
        resolution = { canceled: true };
        throw new WorkflowError('canceled', 'wait_event canceled by signal', { details: { waitedMs } });
      }
      resolution = sig.payload ?? null;
      return {
        outputs: { matched: true, payload: sig.payload ?? null, waitedMs },
        summary: `wait_event matched ${eventKey} after ${waitedMs}ms`,
      };
    } catch (e: any) {
      const waitedMs = Date.now() - t0;
      if (ctx.signal?.aborted) {
        resolution = (ctx.signal.reason as WorkflowError)?.code === 'timeout' ? { timeout: true } : { canceled: true };
        ctx.signal.throwIfAborted();
      }
      if (e instanceof WorkflowError && e.code === 'canceled') resolution = { canceled: true };
      if (e instanceof WorkflowError) throw e;
      throw new WorkflowError('wait_timeout', `wait_event timed out after ${timeoutSec}s waiting on ${eventKey}`, {
        details: { eventKey, waitedMs },
      });
    } finally {
      await bus.resolveWaitToken(token.id, resolution).catch(() => undefined);
      await this.unblockRun(prisma, ctx.runId);
    }
  }

  private async unblockRun(prisma: any, runId: string) {
    await prisma.workflowRun
      .updateMany({ where: { id: runId, status: 'waiting' }, data: { status: 'running', waitingUntil: null } })
      .catch(() => undefined);
  }
}
