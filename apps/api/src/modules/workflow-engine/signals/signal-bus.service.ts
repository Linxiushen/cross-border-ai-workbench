import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter } from 'events';
import { PrismaService } from '../../../common/prisma.service';

/**
 * SignalBus — durable + in-process delivery of cancel / pause / resume / event
 * signals into running workflows (Stream A).
 *
 * Durability:
 *   - Every signal is INSERTed into workflow_signals so a restart can replay.
 *   - The owning WorkflowRun.signalEpoch is bumped atomically; the executor
 *     polls run.signalEpoch between layers to detect mid-flight signals
 *     without needing pub/sub.
 *
 * In-process fast path:
 *   - An internal EventEmitter wakes long-running waits (sleep / wait_event)
 *     immediately when running in the same process; everything else still
 *     works via the next signal-epoch poll.
 *
 * Tenant scoping:
 *   - We always require both runId AND tenantId, and lookups 404 on mismatch.
 *   - Bulk listing endpoints also filter by tenantId.
 */
@Injectable()
export class WorkflowSignalBus {
  private readonly logger = new Logger(WorkflowSignalBus.name);
  private readonly bus = new EventEmitter();

  constructor(private readonly prisma: PrismaService) {
    this.bus.setMaxListeners(1000);
  }

  // ─── Signal write ─────────────────────────────────────────────

  async cancel(tenantId: string, runId: string, source: string | null, reason?: string) {
    return this.emit(tenantId, runId, 'cancel', null, { reason }, source);
  }
  async pause(tenantId: string, runId: string, source: string | null) {
    return this.emit(tenantId, runId, 'pause', null, null, source);
  }
  async resume(tenantId: string, runId: string, source: string | null) {
    return this.emit(tenantId, runId, 'resume', null, null, source);
  }
  /** Deliver an external event into one or more runs waiting on `eventKey`. */
  async event(tenantId: string, eventKey: string, payload: any, source: string | null) {
    const tokens = await this.prisma.workflowWaitToken.findMany({
      where: { tenantId, tokenKey: eventKey, resolved: false },
      take: 200,
    });
    if (tokens.length === 0) {
      this.logger.debug(`event ${eventKey}: no waiting tokens`);
      return { delivered: 0 };
    }
    let delivered = 0;
    for (const t of tokens) {
      try {
        await this.emit(tenantId, t.runId, 'event', eventKey, payload, source);
        delivered++;
      } catch (e: any) {
        this.logger.warn(`event delivery to run=${t.runId} failed: ${e?.message ?? e}`);
      }
    }
    return { delivered };
  }

  /** Generic low-level emit (also exposed for controller singleton event delivery). */
  async emit(
    tenantId: string,
    runId: string,
    kind: 'cancel' | 'pause' | 'resume' | 'event',
    eventKey: string | null,
    payload: any,
    source: string | null,
  ) {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    if (!run || run.tenantId !== tenantId) throw new NotFoundException('run not found');

    const signal = await this.prisma.workflowSignal.create({
      data: {
        runId,
        tenantId,
        kind: kind as any,
        eventKey: eventKey ?? undefined,
        payload: payload ?? undefined,
        source: source ?? undefined,
      },
    });
    // Bump epoch so the executor's next layer-boundary poll observes the change.
    await this.prisma.workflowRun.update({
      where: { id: runId },
      data: { signalEpoch: { increment: 1 } },
    });
    // In-process wake-up for actions that are awaiting on the bus.
    this.bus.emit(`signal:${runId}`, { kind, eventKey, payload, signalId: signal.id });
    return signal;
  }

  // ─── In-process subscribe (for wait_event / sleep) ────────────

  /** Subscribe to all signals for a run. Returns an unsubscribe fn. */
  subscribe(runId: string, fn: (sig: { kind: string; eventKey: string | null; payload: any; signalId: string }) => void) {
    const ch = `signal:${runId}`;
    this.bus.on(ch, fn);
    return () => this.bus.off(ch, fn);
  }

  /** Promise that resolves on the first signal of the given kinds (or any if undefined). */
  waitFor(runId: string, kinds?: Array<'cancel' | 'pause' | 'resume' | 'event'>, timeoutMs?: number, eventKey?: string): Promise<{ kind: string; eventKey: string | null; payload: any }> {
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const unsub = this.subscribe(runId, (s) => {
        if (kinds && !kinds.includes(s.kind as any)) return;
        if (eventKey && s.eventKey !== eventKey) return;
        if (timer) clearTimeout(timer);
        unsub();
        resolve(s);
      });
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          unsub();
          reject(new Error('signal wait timed out'));
        }, timeoutMs);
      }
    });
  }

  // ─── Drain: consume signals + return them ─────────────────────

  /**
   * Atomically mark all currently-unconsumed signals as consumed and return
   * them. Called by the executor at layer boundaries to react to cancel /
   * pause / resume.
   */
  async drainUnconsumed(runId: string) {
    const pending = await this.prisma.workflowSignal.findMany({
      where: { runId, consumed: false },
      orderBy: { createdAt: 'asc' },
    });
    if (pending.length === 0) return [];
    await this.prisma.workflowSignal.updateMany({
      where: { id: { in: pending.map((s) => s.id) } },
      data: { consumed: true, consumedAt: new Date() },
    });
    return pending;
  }

  // ─── Wait token management (used by wait_event action) ───────

  async createWaitToken(input: {
    tenantId: string;
    runId: string;
    nodeId: string;
    tokenKey: string;
    filterExpr?: string;
    expiresAt?: Date;
  }) {
    if (!input.tokenKey) throw new BadRequestException('tokenKey required');
    return this.prisma.workflowWaitToken.create({
      data: {
        tenantId: input.tenantId,
        runId: input.runId,
        nodeId: input.nodeId,
        tokenKey: input.tokenKey,
        filterExpr: input.filterExpr,
        expiresAt: input.expiresAt,
      },
    });
  }

  async resolveWaitToken(id: string, payload: any) {
    return this.prisma.workflowWaitToken.update({
      where: { id },
      data: { resolved: true, resolvedAt: new Date(), resolvedPayload: payload ?? undefined },
    });
  }

  async listSignals(tenantId: string, runId: string) {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    if (!run || run.tenantId !== tenantId) throw new NotFoundException();
    return this.prisma.workflowSignal.findMany({
      where: { runId },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
  }
}
