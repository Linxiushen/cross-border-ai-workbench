import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ImageJobQueue } from './image-job.queue';
import { ImageExecutor } from './image.worker';

@Injectable()
export class ImageScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ImageScheduler.name);
  private timer?: NodeJS.Timeout;
  private dispatching = false;
  private stopped = false;
  private dispatchPending?: Promise<void>;
  private drainPending?: Promise<void>;
  private readonly running = new Set<Promise<unknown>>();

  constructor(private readonly queue: ImageJobQueue, private readonly executor: ImageExecutor) {}

  onApplicationBootstrap() {
    // Operational pause only. Jobs remain durable and resume once enabled.
    if (process.env.IMAGE_WORKER_ENABLED === 'false') { this.stopped = true; return; }
    this.timer = setInterval(() => this.wake(), 1_000);
    this.timer.unref();
    this.wake();
  }

  stopAndDrain(): Promise<void> {
    if (this.drainPending) return this.drainPending;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.drainPending = (async () => {
      await this.dispatchPending;
      // A paid generation already submitted must finish or remain recoverable;
      // never send a second POST just because the process is shutting down.
      await Promise.allSettled([...this.running]);
    })();
    return this.drainPending;
  }

  onModuleDestroy() { return this.stopAndDrain(); }

  /** An optimization only: the periodic database scan remains the source of
   * truth if the process exits before this notification is delivered. */
  wake() {
    if (this.stopped || this.dispatching) return;
    const work = this.dispatch().catch(() => this.logger.error('Image queue dispatch failed; persisted jobs will be checked again'));
    this.dispatchPending = work;
    void work.finally(() => { if (this.dispatchPending === work) this.dispatchPending = undefined; });
  }

  private async dispatch() {
    if (this.dispatching || this.stopped) return;
    this.dispatching = true;
    try {
      // Bounded loop even when a provider completes immediately.
      for (let i = 0; i < 32 && !this.stopped; i++) {
        const lease = await this.queue.claimNext();
        if (!lease) break;
        if (this.stopped) {
          // Claim completed after shutdown began; no provider request has run.
          await this.queue.updateOwned(lease, { status: 'queued', leaseToken: null, leaseUntil: null, workerId: null, startedAt: null, attemptCount: { decrement: 1 } });
          break;
        }
        const task = this.executor.execute(lease.id, lease)
          .catch(() => this.logger.error(`Image worker interrupted for ${lease.id}; recovery is persisted`))
          .finally(() => { this.running.delete(task); this.wake(); });
        this.running.add(task);
      }
    } finally { this.dispatching = false; }
  }
}
