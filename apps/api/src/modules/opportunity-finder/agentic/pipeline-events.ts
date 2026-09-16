import { EventEmitter } from 'node:events';
import { Injectable } from '@nestjs/common';

/**
 * PipelineEvent — discriminated union of every event emitted by
 * OpportunityPipelineService.runPipeline().
 *
 * Each event carries a stable envelope:
 *   - scanId / tenantId          : routing
 *   - ts                         : ISO8601 timestamp
 *   - stage                      : machine-readable stage id (matches event name's middle segment)
 *   - seq                        : per-scan monotonic counter (lets SSE clients dedupe / detect gaps)
 *
 * The `event` field is the wire event name (`opportunity.<stage>.<verb>`) used directly
 * as the SSE `event:` line by the controller. Payload is per-event.
 *
 * Down-stream consumers (SSE controller, AgentRunTrace recorder, frontend store) all key on
 * the `event` field — keep names stable; bump a version string if shape changes.
 */
export type PipelineEvent =
  | {
      event: 'opportunity.scan.queued';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'queued';
      seq: number;
      payload: { seedQuery?: string | null; category?: string | null; marketplace: string };
    }
  | {
      event: 'opportunity.research.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'research';
      seq: number;
      payload: { seedQuery?: string | null; marketplace: string };
    }
  | {
      event: 'opportunity.research.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'research';
      seq: number;
      payload: {
        canonicalQuery: string;
        categories: string[];
        segments: string[];
        relatedQueries: string[];
        durationMs: number;
        usedModel: string;
      };
    }
  | {
      event: 'opportunity.harvest.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'harvest';
      seq: number;
      payload: { seedQuery: string };
    }
  | {
      event: 'opportunity.harvest.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'harvest';
      seq: number;
      payload: { asinCount: number; durationMs: number };
    }
  | {
      event: 'opportunity.cluster.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'cluster';
      seq: number;
      payload: { asinCount: number };
    }
  | {
      event: 'opportunity.cluster.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'cluster';
      seq: number;
      payload: {
        nicheCount: number;
        labels: string[];
        durationMs: number;
        usedModel: string;
      };
    }
  | {
      event: 'opportunity.scoring.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'scoring';
      seq: number;
      payload: { nicheCount: number };
    }
  | {
      event: 'opportunity.scoring.progress';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'scoring';
      seq: number;
      payload: { nicheId: string; label: string; scoreOverall: number; index: number; total: number };
    }
  | {
      event: 'opportunity.scoring.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'scoring';
      seq: number;
      payload: { nicheCount: number; durationMs: number; usedModel: string };
    }
  | {
      event: 'opportunity.brief.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'brief';
      seq: number;
      payload: { nicheCount: number };
    }
  | {
      event: 'opportunity.brief.progress';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'brief';
      seq: number;
      payload: { nicheId: string; label: string; index: number; total: number };
    }
  | {
      event: 'opportunity.brief.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'brief';
      seq: number;
      payload: { briefsCreated: number; durationMs: number; usedModel: string };
    }
  | {
      event: 'opportunity.forecast.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'forecast';
      seq: number;
      payload: { nicheCount: number; durationMs: number };
    }
  | {
      event: 'opportunity.reflection.started';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'reflection';
      seq: number;
      payload: { nicheCount: number };
    }
  | {
      event: 'opportunity.reflection.completed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'reflection';
      seq: number;
      payload: { lowConfidenceCount: number; durationMs: number; usedModel: string };
    }
  | {
      event: 'opportunity.scan.done';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'done';
      seq: number;
      payload: { nicheCount: number; asinCount: number; durationMs: number };
    }
  | {
      event: 'opportunity.scan.failed';
      scanId: string;
      tenantId: string;
      ts: string;
      stage: 'failed';
      seq: number;
      payload: { error: string; failedStage: string; durationMs: number };
    };

export type PipelineEventName = PipelineEvent['event'];

interface ReplayEntry {
  events: PipelineEvent[];
  lastSeenAt: number;
}

const REPLAY_TTL_MS = 5 * 60 * 1000;     // 5 minute replay window
const REPLAY_MAX_PER_SCAN = 200;          // hard cap on retained events per scan
const SWEEP_INTERVAL_MS = 60 * 1000;      // janitor sweep interval

/**
 * OpportunityPipelineBus — singleton in-process pub/sub keyed by scanId.
 *
 * Why a bus rather than passing the onEvent callback through every layer:
 *   - SSE controller subscribes BEFORE the runScan promise resolves; the
 *     fire-and-forget runScan must be able to publish without holding the
 *     subscriber reference.
 *   - Late SSE subscribers (e.g. browser tab opened mid-run) need replay so
 *     they don't miss the queued / research events that fired seconds ago.
 *
 * For multi-process deploys: swap the inner EventEmitter + replay map for
 * Redis Pub/Sub + a TTL'd LIST/STREAM (XADD / XRANGE). The bus interface
 * (subscribe/emit) is intentionally minimal so the swap is mechanical.
 */
class OpportunityPipelineBusImpl {
  private readonly emitter = new EventEmitter();
  private readonly replay = new Map<string, ReplayEntry>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.emitter.setMaxListeners(200);
    // Start the janitor lazily on first use — avoids unref'd timers in tests
    // that import this module but never actually subscribe.
  }

  /** Publish an event. Adds to replay buffer + notifies live subscribers for that scanId. */
  emit(scanId: string, event: PipelineEvent): void {
    this.appendReplay(scanId, event);
    this.emitter.emit(`scan:${scanId}`, event);
    this.emitter.emit('*', event); // global firehose (for tenant-wide listeners)
    this.ensureSweeper();
  }

  /**
   * Subscribe to events for a single scan.
   * Returns an unsubscribe() function. Caller MUST invoke it on
   * disconnect/finally to prevent listener leak.
   */
  subscribe(scanId: string, handler: (event: PipelineEvent) => void): () => void {
    const channel = `scan:${scanId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  /** Tenant-wide firehose — useful for the AgentRunTrace recorder. */
  subscribeAll(handler: (event: PipelineEvent) => void): () => void {
    this.emitter.on('*', handler);
    return () => this.emitter.off('*', handler);
  }

  /** Return all events still inside the replay window for a scanId. */
  getReplay(scanId: string): PipelineEvent[] {
    const entry = this.replay.get(scanId);
    if (!entry) return [];
    return [...entry.events];
  }

  /** Explicit clear — called when a scan reaches a terminal state and the buffer is no longer useful. */
  clear(scanId: string): void {
    this.replay.delete(scanId);
  }

  private appendReplay(scanId: string, event: PipelineEvent): void {
    const now = Date.now();
    let entry = this.replay.get(scanId);
    if (!entry) {
      entry = { events: [], lastSeenAt: now };
      this.replay.set(scanId, entry);
    }
    entry.events.push(event);
    entry.lastSeenAt = now;
    if (entry.events.length > REPLAY_MAX_PER_SCAN) {
      // Keep most recent — drop oldest. Preserve the very first event
      // (usually `queued`) so timeline reconstruction shows the boundary.
      const first = entry.events[0];
      entry.events = [first, ...entry.events.slice(-REPLAY_MAX_PER_SCAN + 1)];
    }
  }

  private ensureSweeper(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    // Don't keep the Node process alive solely for this janitor.
    if (typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref();
  }

  private sweep(): void {
    const cutoff = Date.now() - REPLAY_TTL_MS;
    for (const [scanId, entry] of this.replay.entries()) {
      if (entry.lastSeenAt < cutoff) this.replay.delete(scanId);
    }
    if (this.replay.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }
}

/** Singleton instance — exported as a value so Nest can use it directly as a provider. */
export const opportunityPipelineBus = new OpportunityPipelineBusImpl();

/**
 * Public alias for the singleton.
 *
 * The SSE controller (opportunity-finder-sse.controller.ts) imports
 * `OpportunityPipelineBus` as a value and calls `.subscribe(scanId, handler)`
 * directly without going through DI. Re-export the singleton under the
 * original class name so that contract still works after the move to a
 * class-based provider pattern.
 */
export const OpportunityPipelineBus = opportunityPipelineBus;

/**
 * Nest provider class wrapper — gives DI a typed handle without forcing every consumer
 * to import the singleton constant. Both forms reference the same underlying bus.
 */
@Injectable()
export class OpportunityPipelineBusProvider {
  emit(scanId: string, event: PipelineEvent): void {
    opportunityPipelineBus.emit(scanId, event);
  }
  subscribe(scanId: string, handler: (event: PipelineEvent) => void): () => void {
    return opportunityPipelineBus.subscribe(scanId, handler);
  }
  subscribeAll(handler: (event: PipelineEvent) => void): () => void {
    return opportunityPipelineBus.subscribeAll(handler);
  }
  getReplay(scanId: string): PipelineEvent[] {
    return opportunityPipelineBus.getReplay(scanId);
  }
  clear(scanId: string): void {
    opportunityPipelineBus.clear(scanId);
  }
}
