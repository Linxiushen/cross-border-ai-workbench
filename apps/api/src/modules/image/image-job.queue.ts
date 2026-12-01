import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';
import { IMAGE_PROVIDER, ImageGenerationProvider } from './providers/image-provider.interface';

export const IMAGE_LEASE_MS = 60_000;
export const IMAGE_HEARTBEAT_MS = 15_000;
export interface ImageJobLease { id: string; token: string }
export class ImageLeaseLostError extends Error {
  constructor() { super('Image job lease lost'); this.name = 'ImageLeaseLostError'; }
}

/** ImageJob is the durable queue. Never share the generic queue's automatic
 * retry policy: an uncertain paid generation POST must not be sent twice. */
@Injectable()
export class ImageJobQueue {
  constructor(private readonly prisma: PrismaService, @Inject(IMAGE_PROVIDER) private readonly provider: ImageGenerationProvider) {}

  async claimNext(): Promise<ImageJobLease | null> {
    return this.prisma.$transaction(async (tx) => {
      // All API replicas share this very short lock. Counting and claiming in
      // one transaction enforces the concurrency cap across processes.
      const lock = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(142010, 1) AS acquired`;
      if (!lock[0]?.acquired) return null;
      await this.recoverExpired(tx);
      const limit = Math.max(1, Math.min(32, this.provider.capabilities.maxConcurrency || 1));
      if (await tx.imageJob.count({ where: { status: 'running' } }) >= limit) return null;
      const canResume = ['linkfox', 'routing'].includes(this.provider.name);
      const rows = await tx.$queryRaw<Array<{ id: string; credit_hold_id: string }>>`
        SELECT j.id, j.credit_hold_id FROM image_jobs j
        JOIN credit_holds h ON h.id = j.credit_hold_id AND h.tenant_id = j.tenant_id
          AND h.ref_type = 'image_job' AND h.ref_id = j.id
        WHERE j.status = 'queued' AND h.status IN ('held', 'committed')
          AND COALESCE(array_length(j.output_asset_ids, 1), 0) = 0
          AND ((j.submission_state = 'not_submitted' AND h.status = 'held') OR
            (${canResume} AND j.submission_state = 'accepted' AND j.provider_name = 'linkfox' AND j.provider_task_id IS NOT NULL))
        ORDER BY j.priority DESC, j.queued_at ASC
        LIMIT 1 FOR UPDATE OF j SKIP LOCKED
      `;
      if (!rows.length) return null;
      const token = randomUUID();
      await tx.imageJob.update({ where: { id: rows[0].id }, data: {
        status: 'running', leaseToken: token, leaseUntil: new Date(Date.now() + IMAGE_LEASE_MS),
        workerId: `image:${process.pid}`, startedAt: new Date(), finishedAt: null,
        attemptCount: { increment: 1 },
      } });
      await this.extendHold(tx, rows[0].credit_hold_id);
      return { id: rows[0].id, token };
    }, { maxWait: 10_000, timeout: 15_000 });
  }

  async renew(lease: ImageJobLease): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.imageJob.updateMany({ where: this.ownedWhere(lease), data: { leaseUntil: new Date(Date.now() + IMAGE_LEASE_MS) } });
      if (result.count !== 1) return false;
      const job = await tx.imageJob.findUnique({ where: { id: lease.id }, select: { creditHoldId: true } });
      if (job?.creditHoldId) await this.extendHold(tx, job.creditHoldId);
      return true;
    });
  }

  ownedWhere(lease: ImageJobLease) {
    return { id: lease.id, status: 'running' as const, leaseToken: lease.token, leaseUntil: { gt: new Date() } };
  }

  async updateOwned(lease: ImageJobLease, data: Prisma.ImageJobUpdateManyMutationInput) {
    const result = await this.prisma.imageJob.updateMany({ where: this.ownedWhere(lease), data });
    if (result.count !== 1) throw new ImageLeaseLostError();
  }

  private async extendHold(tx: Prisma.TransactionClient, holdId: string) {
    await tx.creditHold.updateMany({ where: { id: holdId, status: 'held' }, data: { expiresAt: new Date(Date.now() + 30 * 60_000) } });
  }

  private async recoverExpired(tx: Prisma.TransactionClient) {
    const canResume = ['linkfox', 'routing'].includes(this.provider.name);
    // Post-delivery bookkeeping is intentionally not regenerated/replayed.
    // A crashed process must leave a visible finite attention state instead
    // of making the UI poll forever or releasing a successful output's hold.
    await tx.$executeRaw`
      UPDATE image_jobs SET error_code = 'DELIVERY_RECONCILIATION_REQUIRED',
        error_msg = '图片已保留；交付后处理长时间未完成，请管理员核对账单与任务关联，勿重复生成'
      WHERE status = 'done' AND error_code = 'IMAGE_DELIVERY_PENDING'
        AND finished_at < CURRENT_TIMESTAMP - INTERVAL '5 minutes'
    `;
    await tx.$executeRaw`
      UPDATE image_jobs SET status = 'failed', finished_at = CURRENT_TIMESTAMP,
        error_code = 'IMAGE_SUBMISSION_UNKNOWN',
        error_msg = '旧版任务缺少可验证的提交状态，已暂停自动执行并保留积分；请人工核对，勿重复生成'
      WHERE status = 'queued' AND submission_state = 'unknown'
    `;
    await tx.$executeRaw`
      UPDATE image_jobs SET status = 'failed', finished_at = CURRENT_TIMESTAMP,
        error_code = 'IMAGE_RECOVERY_REQUIRED',
        error_msg = '原任务供应商未配置为可恢复模式，已暂停并保留原任务 ID 和积分；不会重新提交生成'
      WHERE status = 'queued' AND submission_state = 'accepted'
        AND (NOT ${canResume} OR provider_name IS DISTINCT FROM 'linkfox' OR provider_task_id IS NULL)
    `;
    await tx.$executeRaw`
      UPDATE image_jobs SET
        status = (CASE WHEN submission_state = 'not_submitted' OR
          (${canResume} AND provider_name = 'linkfox' AND provider_task_id IS NOT NULL)
          THEN 'queued' ELSE 'failed' END)::"JobStatus",
        submission_state = CASE WHEN provider_task_id IS NOT NULL THEN 'accepted'
          WHEN submission_state = 'not_submitted' THEN 'not_submitted' ELSE 'unknown' END,
        error_code = CASE WHEN submission_state = 'not_submitted' THEN NULL
          WHEN provider_task_id IS NOT NULL THEN 'IMAGE_RECOVERY_REQUIRED' ELSE 'IMAGE_SUBMISSION_UNKNOWN' END,
        error_msg = CASE WHEN submission_state = 'not_submitted' THEN NULL
          WHEN provider_task_id IS NOT NULL THEN '服务中断，已保留供应商原任务 ID；仅恢复原任务查询，不会重新生成'
          ELSE '服务中断，上游提交结果未知；已暂停自动重试并保留积分，请联系管理员核对，勿重复生成' END,
        lease_token = NULL, lease_until = NULL, worker_id = NULL,
        finished_at = CASE WHEN submission_state = 'not_submitted' OR
          (${canResume} AND provider_name = 'linkfox' AND provider_task_id IS NOT NULL)
          THEN NULL ELSE CURRENT_TIMESTAMP END
      WHERE status = 'running' AND (lease_until IS NULL OR lease_until < CURRENT_TIMESTAMP)
    `;
    // A crash before hold linkage cannot leave a permanently active task, and
    // an expired/reverted hold must never finance a new paid submission.
    await tx.$executeRaw`
      UPDATE image_jobs j SET status = 'failed', finished_at = CURRENT_TIMESTAMP,
        error_code = CASE WHEN j.submission_state = 'not_submitted' THEN 'IMAGE_CREDIT_HOLD_UNAVAILABLE' ELSE 'IMAGE_RECOVERY_REQUIRED' END,
        error_msg = '积分预占尚未就绪或已失效，任务已暂停；未重新提交供应商'
      WHERE j.status = 'queued' AND j.queued_at < CURRENT_TIMESTAMP - INTERVAL '1 minute'
        AND NOT EXISTS (SELECT 1 FROM credit_holds h WHERE h.id = j.credit_hold_id
          AND h.tenant_id = j.tenant_id AND h.ref_type = 'image_job' AND h.ref_id = j.id
          AND (h.status = 'held' OR (j.submission_state = 'accepted' AND h.status = 'committed')))
    `;
  }
}
