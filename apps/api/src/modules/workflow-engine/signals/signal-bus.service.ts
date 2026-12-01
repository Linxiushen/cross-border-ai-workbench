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
      where: { tenantId, tokenKey: eventKey, resolved: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      take: 200,
    });
    if (tokens.length === 0) {
      this.logger.debug(`event ${eventKey}: no waiting tokens`);
      return { delivered: 0 };
    }
    let delivered = 0;
    for (const runId of new Set(tokens.map((t) => t.runId))) {
      try {
        await this.emit(tenantId, runId, 'event', eventKey, payload, source);
        delivered++;
      } catch (e: any) {
        this.logger.warn(`event delivery to run=${runId} failed`);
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
  waitFor(runId: string, kinds?: Array<'cancel' | 'pause' | 'resume' | 'event'>, timeoutMs?: number, eventKey?: string, signal?: AbortSignal, since?: Date): Promise<{ kind: string; eventKey: string | null; payload: any }> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let pollTimer: NodeJS.Timeout | undefined;
      let unsub = () => {};
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (pollTimer) clearTimeout(pollTimer);
        unsub();
        signal?.removeEventListener('abort', abort);
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const abort = () => fail(signal?.reason ?? new Error('signal wait canceled'));
      const receive = (s: { kind: string; eventKey: string | null; payload: any }) => {
        if (settled) return;
        if (kinds && !kinds.includes(s.kind as any)) return;
        // Event-key filtering must not discard a run-wide cancel/pause signal.
        if (eventKey && s.kind === 'event' && s.eventKey !== eventKey) return;
        settled = true;
        cleanup();
        resolve(s);
      };
      unsub = this.subscribe(runId, receive);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => fail(new Error('signal wait timed out')), timeoutMs);
      }
      // Subscribe before reading persisted signals to close the creation /
      // subscription gap. Non-overlapping polls also observe other API processes.
      const poll = async () => {
        try {
          const pending = await this.prisma.workflowSignal.findFirst({
            where: {
              runId, consumed: false,
              ...(kinds ? { kind: { in: kinds } } : {}),
              ...(since ? { createdAt: { gte: since } } : {}),
              ...(eventKey ? { OR: [{ kind: { not: 'event' as const } }, { kind: 'event' as const, eventKey }] } : {}),
            },
            orderBy: { createdAt: 'asc' },
          });
          if (pending) receive(pending);
        } catch {
          // A transient DB failure does not destroy the local fast path or extend
          // the deadline. The next poll can recover while this waiter is active.
        } finally {
          if (!settled) pollTimer = setTimeout(() => { void poll(); }, 1_000);
        }
      };
      void poll();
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
