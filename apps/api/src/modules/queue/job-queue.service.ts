import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

export type JobHandler = (payload: any, job: { id: string; attempts: number }) => Promise<void>;

export interface EnqueueOptions {
  priority?: number;
  delaySeconds?: number;
  maxAttempts?: number;
}

/**
 * JobQueueService — Postgres-only 任务队列
 *
 * 为什么不用 Redis/BullMQ:
 *   - 多一个服务 = 多一个故障点 + 多 80MB node_modules + 多份运维负担
 *   - 我们任务量预估 < 1000/s，PG 完全够用（实测单机 10000/s easy）
 *
 * 核心 SQL: SELECT ... FOR UPDATE SKIP LOCKED
 *   - PG 9.5+ 支持
 *   - 多 worker 并发拉取，自动跳过别人锁住的行
 *   - 不会丢、不会重（同一行同一时刻只能被一个 worker 拿到）
 *
 * 设计:
 *   - 一个 worker 一次拉一批（默认 10），处理完再拉
 *   - 失败自动 exponential backoff retry，超过 maxAttempts 进 dead
 *   - 定期清理 done > 7 天的记录
 */
@Injectable()
export class JobQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(JobQueueService.name);
  private readonly workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly pollIntervals = new Map<string, NodeJS.Timeout>();
  private shutdown = false;

  constructor(private readonly prisma: PrismaService) {}

  /** 注册 worker — 一个 queue 一个 handler */
  registerWorker(queue: string, handler: JobHandler, opts: { pollMs?: number; batchSize?: number } = {}) {
    this.handlers.set(queue, handler);
    const poll = async () => {
      if (this.shutdown) return;
      const batch = opts.batchSize ?? 5;
      try {
        const taken = await this.takeBatch(queue, batch);
        for (const job of taken) {
          this.run(queue, job).catch((e) => this.logger.error(`run job ${job.id} failed: ${e?.message}`));
        }
      } catch (e: any) {
        this.logger.warn(`Poll error for queue ${queue}: ${e.message}`);
      }
    };
    const intervalMs = opts.pollMs ?? 1000;
    this.pollIntervals.set(queue, setInterval(poll, intervalMs));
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
    const rows = await this.prisma.$queryRaw<Array<{
      id: bigint;
      payload: any;
      attempts: number;
      max_attempts: number;
    }>>`
      UPDATE job_queue
      SET status = 'running',
          attempts = attempts + 1,
          locked_at = NOW(),
          locked_by = ${this.workerId}
      WHERE id IN (
        SELECT id FROM job_queue
        WHERE queue = ${queue}
          AND status = 'pending'
          AND run_at <= NOW()
        ORDER BY priority DESC, run_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, payload, attempts, max_attempts
    `;
    return rows;
  }

  private async run(queue: string, job: { id: bigint; payload: any; attempts: number; max_attempts: number }) {
    const handler = this.handlers.get(queue);
    if (!handler) {
      await this.markDead(job.id, 'no handler registered');
      return;
    }
    try {
      await handler(job.payload, { id: job.id.toString(), attempts: job.attempts });
      await this.prisma.jobQueueItem.update({
        where: { id: job.id },
        data: { status: 'done', finishedAt: new Date() },
      });
    } catch (err: any) {
      const message = err?.message ?? 'unknown error';
      if (job.attempts >= job.max_attempts) {
        await this.markDead(job.id, message);
      } else {
        // 退避重试：2^attempts * 5s，最大 5 分钟
        const backoffSeconds = Math.min(Math.pow(2, job.attempts) * 5, 300);
        await this.prisma.jobQueueItem.update({
          where: { id: job.id },
          data: {
            status: 'pending',
            lastError: message,
            runAt: new Date(Date.now() + backoffSeconds * 1000),
            lockedAt: null,
            lockedBy: null,
          },
        });
        this.logger.warn(`Job ${job.id} failed (try ${job.attempts}/${job.max_attempts}): ${message}, retry in ${backoffSeconds}s`);
      }
    }
  }

  private async markDead(id: bigint, error: string) {
    await this.prisma.jobQueueItem.update({
      where: { id },
      data: { status: 'dead', lastError: error, finishedAt: new Date() },
    });
    this.logger.error(`Job ${id} → DEAD: ${error}`);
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
    const row = await this.prisma.jobQueueItem.findUnique({ where: { id } });
    if (!row) return { replayed: false, status: 'not_found' };
    if (row.status !== 'dead' && row.status !== 'failed') {
      return { replayed: false, status: row.status };
    }
    await this.prisma.jobQueueItem.update({
      where: { id },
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

  onModuleDestroy() {
    this.shutdown = true;
    for (const int of this.pollIntervals.values()) clearInterval(int);
  }
}
