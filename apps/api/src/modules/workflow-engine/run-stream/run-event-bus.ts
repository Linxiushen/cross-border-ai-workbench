import { Injectable, Logger } from '@nestjs/common';

/**
 * Run event bus — Stream D
 *
 * In-memory pub-sub for workflow run lifecycle events, plus a short rolling
 * replay buffer per runId so SSE subscribers that connect *after* the run
 * started can still rebuild the timeline they would otherwise have missed.
 *
 * Why not Subject<...> directly:
 *  - We need per-runId fan-out and per-runId replay; a single shared Subject
 *    would force every SSE consumer to receive every tenant's events and
 *    filter client-side. That's a privacy footgun and wasted CPU.
 *  - The notification bus (./notification-bus.ts) intentionally has no
 *    replay buffer — losing one toast is fine. Losing the first half of a
 *    Gantt waterfall, on the other hand, makes the debugger useless.
 *
 * Multi-process note:
 *  - This is single-process only. When the API gains horizontal scaling we
 *    need to swap the underlying transport for Redis Pub/Sub + a Redis-backed
 *    sorted-set replay buffer. The handler/subscribe surface stays identical.
 */

export type RunEventKind =
  | 'run.started'
  | 'run.completed'
  | 'run.failed'
  | 'node.started'
  | 'node.progress'
  | 'node.completed'
  | 'node.failed'
  | 'node.retrying';

export interface RunEvent {
  kind: RunEventKind;
  runId: string;
  ts: number; // epoch ms
  /** Sequence number per runId — clients use this to dedup on reconnect. */
  seq: number;
  /** Free-form payload. Always JSON-serializable. */
  data: Record<string, any>;
}

type Handler = (e: RunEvent) => void;

/** Events older than this are dropped from the replay buffer. */
const REPLAY_TTL_MS = 5 * 60 * 1000;
/** Hard cap per runId so a chatty workflow doesn't eat memory. */
const REPLAY_MAX_PER_RUN = 500;
/** How often the GC sweep runs. Tied to TTL/2 so a single tick can drop a buffer. */
const GC_INTERVAL_MS = 60 * 1000;

interface RunBucket {
  buf: RunEvent[];
  seq: number;
  handlers: Set<Handler>;
  lastActivityMs: number;
}

@Injectable()
export class RunEventBus {
  private readonly logger = new Logger(RunEventBus.name);
  private readonly buckets = new Map<string, RunBucket>();
  private readonly gcTimer: ReturnType<typeof setInterval>;

  constructor() {
    this.gcTimer = setInterval(() => this.gc(), GC_INTERVAL_MS);
    // The timer keeps the process alive in tests; unref so it doesn't.
    if (typeof (this.gcTimer as any).unref === 'function') {
      (this.gcTimer as any).unref();
    }
  }

  /**
   * Publish an event for a given runId. Allocates a sequence number,
   * appends to the replay buffer, then fans out to subscribers.
   * Subscriber handlers are isolated — one throwing handler does not
   * stop the rest from receiving.
   */
  emit(runId: string, kind: RunEventKind, data: Record<string, any> = {}): RunEvent {
    const bucket = this.bucketFor(runId);
    bucket.seq += 1;
    const evt: RunEvent = {
      kind,
      runId,
      ts: Date.now(),
      seq: bucket.seq,
      data,
    };
    bucket.buf.push(evt);
    if (bucket.buf.length > REPLAY_MAX_PER_RUN) {
      // Drop oldest — keep the tail. The Gantt only needs the most recent
      // window anyway; older events tend to belong to ancient retries.
      bucket.buf.splice(0, bucket.buf.length - REPLAY_MAX_PER_RUN);
    }
    bucket.lastActivityMs = evt.ts;
    for (const h of bucket.handlers) {
      try {
        h(evt);
      } catch (err: any) {
        this.logger.warn(`run-event handler threw for ${runId}: ${err?.message ?? err}`);
      }
    }
    return evt;
  }

  /**
   * Subscribe to future events for a runId AND immediately replay any buffered
   * events from the last 5 minutes. The returned unsubscribe is idempotent.
   */
  subscribe(runId: string, handler: Handler): () => void {
    const bucket = this.bucketFor(runId);
    // Replay first so the subscriber sees a coherent stream — replay then live.
    // We snapshot the array to avoid double-delivery if `emit` runs mid-iteration.
    const snapshot = bucket.buf.slice();
    for (const e of snapshot) {
      try {
        handler(e);
      } catch (err: any) {
        this.logger.warn(`run-event replay handler threw for ${runId}: ${err?.message ?? err}`);
      }
    }
    bucket.handlers.add(handler);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      bucket.handlers.delete(handler);
      // Don't delete the bucket on the last unsubscribe — keep replay alive
      // for any reconnecting client until GC sweeps it on TTL.
    };
  }

  /** Test/debug helper: returns the most recent N buffered events for a run. */
  snapshot(runId: string, limit = 100): RunEvent[] {
    const bucket = this.buckets.get(runId);
    if (!bucket) return [];
    return bucket.buf.slice(-limit);
  }

  /** Stop the GC timer (used by test teardown). */
  shutdown(): void {
    clearInterval(this.gcTimer);
  }

  private bucketFor(runId: string): RunBucket {
    let b = this.buckets.get(runId);
    if (!b) {
      b = { buf: [], seq: 0, handlers: new Set(), lastActivityMs: Date.now() };
      this.buckets.set(runId, b);
    }
    return b;
  }

  private gc(): void {
    const cutoff = Date.now() - REPLAY_TTL_MS;
    for (const [runId, bucket] of this.buckets) {
      // Drop expired events
      if (bucket.buf.length > 0) {
        const firstFresh = bucket.buf.findIndex((e) => e.ts >= cutoff);
        if (firstFresh > 0) {
          bucket.buf.splice(0, firstFresh);
        } else if (firstFresh === -1) {
          bucket.buf.length = 0;
        }
      }
      // Bucket is fully dead — no handlers, no buffered events, idle for TTL
      if (
        bucket.buf.length === 0 &&
        bucket.handlers.size === 0 &&
        bucket.lastActivityMs < cutoff
      ) {
        this.buckets.delete(runId);
      }
    }
  }
}
