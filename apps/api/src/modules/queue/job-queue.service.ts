import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

export type JobHandler = (payload: any, job: { id: string; attempts: number }) => Promise<void>;

export interface EnqueueOptions {
  priority?: number;
  delaySeconds?: number;
  maxAttempts?: number;
}

type ClaimedJob = { id: bigint; payload: any; attempts: number; max_attempts: number };

/**
 * JobQueueService — Postgres-only 任务队列
 *
 * 为什么不用 Redis/BullMQ:
 *   - 多一个服务 = 多一个故障点 + 多 80MB node_modules + 多份运维负担
 *   - 复用已有数据库，吞吐上限需要按实际部署测量。
 *
   * 核心 SQL: materialized candidate set + FOR UPDATE SKIP LOCKED
   *   - PostgreSQL 12+（部署使用 16）；固定候选集避免 LIMIT 子查询被重扫
 *   - 多 worker 并发拉取，自动跳过别人锁住的行
 *   - 领取互斥；崩溃后可重投，handler 的外部副作用仍需使用业务幂等键。
 *
 * 设计:
 *   - 每个 queue 按剩余并发容量领取（默认 5），数据库慢时不叠加 poll
 *   - 失败自动 exponential backoff retry，超过 maxAttempts 进 dead
 *   - 定期清理 done > 7 天的记录
 */
@Injectable()
export class JobQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(JobQueueService.name);
  private readonly workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly pollIntervals = new Map<string, NodeJS.Timeout>();
  private readonly pending = new Set<Promise<unknown>>();
  private shutdown = false;
  private drainPromise?: Promise<void>;

  constructor(private readonly prisma: PrismaService) {}

  /** 注册 worker — 一个 queue 一个 handler */
  registerWorker(queue: string, handler: JobHandler, opts: { pollMs?: number; batchSize?: number } = {}) {
    if (this.shutdown) throw new Error('Queue is shutting down');
    if (this.handlers.has(queue)) throw new Error(`Worker already registered for queue ${queue}`);
    const batch = opts.batchSize ?? 5;
    const intervalMs = opts.pollMs ?? 1000;
    if (!queue || !Number.isInteger(batch) || batch < 1 || batch > 100 || !Number.isFinite(intervalMs) || intervalMs < 100) {
      throw new Error('Invalid worker queue, batch size or polling interval');
    }
    this.handlers.set(queue, handler);
    let polling = false;
    let active = 0;
    const poll = async () => {
      if (this.shutdown || polling || active >= batch) return;
      polling = true;
      try {
        const taken = await this.takeBatch(queue, batch - active);
        for (const job of taken) {
          if (this.shutdown) {
            await this.releaseClaim(job);
            continue;
          }
          active++;
          this.track(this.run(queue, job)
            .catch(() => this.logger.error(`run job ${job.id} could not be finalized`))
            .finally(() => { active--; }));
        }
      } catch {
        this.logger.warn(`Poll error for queue ${queue}`);
      } finally {
        polling = false;
      }
    };
    this.pollIntervals.set(queue, setInterval(() => { if (!this.shutdown && !polling && active < batch) this.track(poll()); }, intervalMs));
    this.logger.log(`Worker registered: queue=${queue} interval=${intervalMs}ms id=${this.workerId}`);
  }

  /** 入队 */
  async enqueue(queue: string, payload: any, opts: EnqueueOptions = {}): Promise<bigint> {
    const runAt = opts.delaySeconds ? new Date(Date.now() + opts.delaySeconds * 1000) : new Date();
    const row = await this.prisma.jobQueueItem.create({
      data: {
        queue,
        payload,
        priority: opts.priority ?? 50,
        maxAttempts: opts.maxAttempts ?? 3,
        runAt,
      },
    });
    return row.id;
  }

  /** 主拉取：FOR UPDATE SKIP LOCKED */
  private async takeBatch(queue: string, limit: number) {
    const rows = await this.prisma.$queryRaw<ClaimedJob[]>`
      WITH picked AS MATERIALIZED (
        SELECT id FROM job_queue
        WHERE queue = ${queue}
          AND status = 'pending'
          AND run_at <= NOW()
        ORDER BY priority DESC, run_at ASC, id ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE job_queue AS job
      SET status = 'running',
          attempts = job.attempts + 1,
          locked_at = NOW(),
          locked_by = ${this.workerId}
      FROM picked
      WHERE job.id = picked.id AND job.status = 'pending'
      RETURNING job.id, job.payload, job.attempts, job.max_attempts
    `;
    return rows;
  }

  private owned(job: ClaimedJob) {
    return { id: job.id, status: 'running' as const, lockedBy: this.workerId, attempts: job.attempts };
  }

  private async releaseClaim(job: ClaimedJob) {
    await this.prisma.jobQueueItem.updateMany({
      where: this.owned(job),
      data: { status: 'pending', attempts: { decrement: 1 }, lockedAt: null, lockedBy: null },
    });
  }

  private track(promise: Promise<unknown>) {
    this.pending.add(promise);
    void promise.finally(() => this.pending.delete(promise)).catch(() => {});
  }

  private async run(queue: string, job: ClaimedJob) {
    const handler = this.handlers.get(queue);
    if (!handler) {
      await this.markDead(job, 'no handler registered');
      return;
    }
    let heartbeatPending: Promise<unknown> | undefined;
    const heartbeat = setInterval(() => {
      if (heartbeatPending) return;
      heartbeatPending = this.prisma.jobQueueItem.updateMany({
        where: this.owned(job), data: { lockedAt: new Date() },
      }).catch(() => this.logger.warn(`Could not renew job ${job.id}`))
        .finally(() => { heartbeatPending = undefined; });
    }, 30_000);
    heartbeat.unref();
    let failure: unknown;
    let failed = false;
    try {
      await handler(job.payload, { id: job.id.toString(), attempts: job.attempts });
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      clearInterval(heartbeat);
      // A renewal already in flight also owns a database write. Do not finish
      // draining this job while that write can still outlive Prisma.
      await heartbeatPending;
    }
    if (failed) {
      const message = String((failure as Error)?.message ?? 'unknown error').slice(0, 4_000);
      if (job.attempts >= job.max_attempts) {
        await this.markDead(job, message);
      } else {
        // 退避重试：2^attempts * 5s，最大 5 分钟
        const backoffSeconds = Math.min(Math.pow(2, job.attempts) * 5, 300);
        await this.prisma.jobQueueItem.updateMany({
          where: this.owned(job),
          data: {
            status: 'pending',
            lastError: message,
            runAt: new Date(Date.now() + backoffSeconds * 1000),
            lockedAt: null,
            lockedBy: null,
          },
        });
        this.logger.warn(`Job ${job.id} failed (try ${job.attempts}/${job.max_attempts}), retry in ${backoffSeconds}s`);
      }
    } else {
      // A database failure here must not be mistaken for a handler failure.
      // Keep the owned lease for recovery rather than immediately replaying a
      // successfully completed external side effect.
      await this.prisma.jobQueueItem.updateMany({
        where: this.owned(job),
        data: { status: 'done', finishedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
      });
    }
  }

  private async markDead(job: ClaimedJob, error: string) {
    await this.prisma.jobQueueItem.updateMany({
      where: this.owned(job),
      data: { status: 'dead', lastError: error, finishedAt: new Date(), lockedAt: null, lockedBy: null },
    });
    this.logger.error(`Job ${job.id} → DEAD`);
  }

  /** 拉 dead letter queue 给 admin 看 */
  async listDead(limit = 50) {
    return this.prisma.jobQueueItem.findMany({
      where: { status: 'dead' },
      orderBy: { finishedAt: 'desc' },
      take: limit,
    });
  }

  /** 一次性诊断信息 */
  async stats() {
    const rows = await this.prisma.$queryRaw<Array<{ queue: string; status: string; n: bigint }>>`
      SELECT queue, status, COUNT(*)::bigint AS n
      FROM job_queue
      GROUP BY queue, status
    `;
    return rows.map((r) => ({ queue: r.queue, status: r.status, count: Number(r.n) }));
  }

  /** 回收僵尸（worker 崩了，row 卡在 running 超过 10 分钟） */
  async reclaimStuck() {
    const result = await this.prisma.jobQueueItem.updateMany({
      where: {
        status: 'running',
        lockedAt: { lt: new Date(Date.now() - 10 * 60 * 1000) },
      },
      data: { status: 'pending', lockedAt: null, lockedBy: null },
    });
    if (result.count > 0) this.logger.warn(`Reclaimed ${result.count} stuck jobs`);
    return result.count;
  }

  /** 7 天前 done 清理 */
  async purgeOld() {
    const result = await this.prisma.jobQueueItem.deleteMany({
      where: { status: 'done', finishedAt: { lt: new Date(Date.now() - 7 * 86_400_000) } },
    });
    return result.count;
  }

  /**
   * 重新激活一条 dead/failed 作业 —— 重置 attempts、清错、立即排队。
   * 用法: webhook 死信修复后 admin 手动重投。
   */
  async replay(id: bigint): Promise<{ replayed: boolean; status: string }> {
    const result = await this.prisma.jobQueueItem.updateMany({
      where: { id, status: { in: ['dead', 'failed'] } },
      data: {
        status: 'pending',
        attempts: 0,
        lastError: null,
        runAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        finishedAt: null,
      },
    });
    if (result.count !== 1) {
      const row = await this.prisma.jobQueueItem.findUnique({ where: { id } });
      return { replayed: false, status: row?.status ?? 'not_found' };
    }
    this.logger.log(`Job ${id} replayed`);
    return { replayed: true, status: 'pending' };
  }

  /** 批量 replay 一个 queue 的所有 dead；返回 replayed 数量。 */
  async replayDeadInQueue(queue: string): Promise<number> {
    const result = await this.prisma.jobQueueItem.updateMany({
      where: { queue, status: 'dead' },
      data: {
        status: 'pending',
        attempts: 0,
        lastError: null,
        runAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        finishedAt: null,
      },
    });
    if (result.count > 0) this.logger.log(`Replayed ${result.count} dead jobs in queue=${queue}`);
    return result.count;
  }

  onModuleDestroy(): Promise<void> { return this.stopAndDrain(); }

  stopAndDrain(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    this.shutdown = true;
    for (const int of this.pollIntervals.values()) clearInterval(int);
    this.pollIntervals.clear();
    this.drainPromise = this.drainPending();
    return this.drainPromise;
  }

  private async drainPending(): Promise<void> {
    if (!this.pending.size) return;
    let timeout: NodeJS.Timeout | undefined;
    try {
      // Bound local draining; unfinished durable leases remain recoverable.
      await Promise.race([
        Promise.allSettled([...this.pending]),
        new Promise<void>((resolve) => { timeout = setTimeout(resolve, 10_000); timeout.unref(); }),
      ]);
    } finally { if (timeout) clearTimeout(timeout); }
  }
}
