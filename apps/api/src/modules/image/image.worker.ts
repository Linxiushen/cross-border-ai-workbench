import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import { StorageService } from '../storage/storage.service';
import { WorkstationProjectsService } from '../workstation-projects/workstation-projects.service';
import { ImageJobQueue, ImageJobLease, ImageLeaseLostError, IMAGE_HEARTBEAT_MS, IMAGE_LEASE_MS } from './image-job.queue';
import {
  IMAGE_PROVIDER,
  ImageGenerationProvider,
  FeatureCode,
  GeneratedOutput,
  ImageProviderTerminalError,
} from './providers/image-provider.interface';

@Injectable()
export class ImageExecutor {
  private readonly logger = new Logger(ImageExecutor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly storage: StorageService,
    @Inject(IMAGE_PROVIDER) private readonly provider: ImageGenerationProvider,
    private readonly projects: WorkstationProjectsService,
    private readonly queue: ImageJobQueue,
  ) {}

  async execute(jobId: string, lease: ImageJobLease) {
    const dbJob = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    if (lease.id !== jobId || !dbJob || dbJob.status !== 'running' || dbJob.leaseToken !== lease.token || !dbJob.leaseUntil || dbJob.leaseUntil <= new Date() || dbJob.outputAssetIds.length) return;

    let outputsPersisted = false;
    let submitted = !!dbJob.providerTaskId;
    let acceptedId = dbJob.providerTaskId;
    let acceptedProvider = dbJob.providerName;
    let renewing = false;
    const abort = new AbortController();
    const heartbeat = setInterval(() => {
      if (renewing || outputsPersisted) return;
      renewing = true;
      void this.queue.renew(lease).then((owned) => { if (!owned && !outputsPersisted) abort.abort(); })
        .catch(() => { if (!outputsPersisted) abort.abort(); }).finally(() => { renewing = false; });
    }, IMAGE_HEARTBEAT_MS);
    heartbeat.unref();
    const warnings: string[] = [];
    let finalWarningCode: string | null = null;
    try {
      // Resuming an accepted ID must never pass through a provider that would
      // ignore it and purchase another generation.
      if (acceptedId && (acceptedProvider !== 'linkfox' || !['linkfox', 'routing'].includes(this.provider.name))) throw new Error('原任务供应商不可恢复，禁止重新提交生成');
      const request = {
        jobId,
        featureCode: dbJob.featureCode as FeatureCode,
        inputs: dbJob.inputs as any,
        providerTaskId: dbJob.providerTaskId ?? undefined,
        providerName: dbJob.providerName ?? undefined,
        signal: abort.signal,
        onSubmitted: async (providerTaskId: string, providerName: string) => {
          await this.queue.updateOwned(lease, { providerTaskId, providerName, submissionState: 'accepted' });
          acceptedId = providerTaskId;
          acceptedProvider = providerName;
        },
      };
      await this.provider.validateRequest?.(request);
      await this.queue.updateOwned(lease, acceptedId ? { submissionState: 'accepted' } : { submissionState: 'submitting' });
      submitted = true;
      const result = await this.provider.generate(request);
      if (abort.signal.aborted) throw new ImageLeaseLostError();
      if (!result.outputs.length) throw new Error('供应商没有返回可交付产物，未结算积分');

      // Mirror vendor URLs into permanent storage. A mirror failure retains
      // the temporary deliverable with an explicit storage degradation warning.
      const mirrored = await Promise.all(
        result.outputs.map((out, index) => this.mirrorOutput(out, dbJob.tenantId, jobId, lease.token, index)),
      );
      if (mirrored.some((output) => output.metadata.degraded === true)) {
        warnings.push('部分图片未永久归档，当前为供应商临时链接，可能到期；请尽快下载并检查对象存储');
        finalWarningCode = 'STORAGE_MIRROR_DEGRADED';
      }

      const assets = await this.prisma.$transaction(async (tx) => {
        // Lock and fence the job before inserting any assets. A rollback keeps
        // both assets and done state invisible; a stale worker inserts nothing.
        const fenced = await tx.imageJob.updateMany({ where: this.queue.ownedWhere(lease), data: { leaseUntil: new Date(Date.now() + IMAGE_LEASE_MS) } });
        if (fenced.count !== 1) throw new ImageLeaseLostError();
        const created = await Promise.all(mirrored.map((m) => tx.asset.create({
          data: {
            tenantId: dbJob.tenantId,
            userId: dbJob.userId,
            kind: 'generated',
            mimeType: m.mimeType,
            width: m.width,
            height: m.height,
            durationMs: m.durationMs,
            storageUrl: m.storageUrl,
            cdnUrl: m.cdnUrl,
            sourceJobId: jobId,
            metadata: m.metadata as any,
            moderationStatus: 'passed',
          },
        })));
        const finished = await tx.imageJob.updateMany({
          where: this.queue.ownedWhere(lease),
          data: {
            status: 'done',
            submissionState: 'delivered',
            leaseToken: null,
            leaseUntil: null,
            workerId: null,
            finishedAt: new Date(),
            outputAssetIds: created.map((a) => a.id),
            providerName: result.modelInfo.provider,
            // Done means vendor outputs are durable. Keep UI polling until
            // billing and task attachment have both finished.
            errorCode: 'IMAGE_DELIVERY_PENDING',
            errorMsg: [...warnings, '图片已生成，正在核对积分与关联任务，勿重复生成'].join('；'),
          },
        });
        if (finished.count !== 1) throw new ImageLeaseLostError();
        return created;
      });
      outputsPersisted = true;
      clearInterval(heartbeat);

      if (dbJob.creditHoldId) {
        try {
          // Reconciliation queries an already accepted vendor task. Its first
          // successful execution may already have charged this exact hold.
          const hold = await this.prisma.creditHold.findUnique({ where: { id: dbJob.creditHoldId } });
          if (hold?.status !== 'committed') {
            const requestedCount = Number((dbJob.inputs as Record<string, unknown>).count ?? 1);
            const units = Number.isInteger(requestedCount) && requestedCount > 0 ? requestedCount : 1;
            // Pricing rules are per image/video. Partial vendor success must
            // release the unused part of the original hold, never bill missing outputs.
            const actualAmount = hold ? Math.min(hold.amount, Math.round(hold.amount * Math.min(assets.length, units) / units)) : undefined;
            await this.billing.commitHold(dbJob.creditHoldId, actualAmount);
          }
        }
        catch {
          warnings.push('图片已生成；积分结算待核对，请联系管理员，勿重复生成');
          finalWarningCode = 'BILLING_RECONCILIATION_REQUIRED';
          this.logger.error(`Job ${jobId} succeeded but billing requires reconciliation`);
        }
      }
      const taskId = (dbJob.inputs as Record<string, unknown>)._workstationTaskId;
      if (typeof taskId === 'string' && result.modelInfo.provider !== 'mock') {
        // A task conflict must not refund successful vendor generation or hide assets.
        try {
          await this.projects.attachGeneratedAssets({ tenantId: dbJob.tenantId, userId: dbJob.userId, taskId, sourceJobId: jobId, assetIds: assets.map((a) => a.id) });
        } catch {
          warnings.push('图片已生成；任务状态发生变化，素材仍保存在素材库，请手动关联');
          finalWarningCode = finalWarningCode === 'BILLING_RECONCILIATION_REQUIRED' ? 'DELIVERY_RECONCILIATION_REQUIRED' : 'TASK_ATTACHMENT_FAILED';
        }
      }
      // Clear the pending marker only after all post-delivery operations. A
      // failure here leaves done intact and requires reconciliation, not retry.
      await this.prisma.imageJob.updateMany({ where: { id: jobId, status: 'done' }, data: { errorCode: finalWarningCode, errorMsg: warnings.join('；') || null } });
      this.logger.log(`Job ${jobId} done (${assets.length} outputs)`);
    } catch (err: any) {
      if (outputsPersisted) {
        // A secondary bookkeeping failure must never make delivered vendor
        // outputs look ungenerated or refund an already charged generation.
        warnings.push('图片已生成并保留；后续交付状态记录异常，请核对素材库与账单，勿重复生成');
        await this.prisma.imageJob.updateMany({ where: { id: jobId, status: 'done' }, data: { errorCode: 'DELIVERY_RECONCILIATION_REQUIRED', errorMsg: warnings.join('；') } }).catch(() => {});
        this.logger.error(`Job ${jobId} delivered outputs but bookkeeping requires reconciliation`);
        return;
      }
      if (err instanceof ImageLeaseLostError || abort.signal.aborted) return;
      const definitiveFailure = !submitted || err instanceof ImageProviderTerminalError;
      const errorCode = definitiveFailure ? (err instanceof ImageProviderTerminalError ? err.code : 'PROVIDER_ERROR') : acceptedId ? 'IMAGE_RECOVERY_REQUIRED' : 'IMAGE_SUBMISSION_UNKNOWN';
      // Avoid vendor response bodies/signed URLs in logs and user-visible
      // infrastructure errors. Exact provider details stay with the provider.
      this.logger.error(`Job ${jobId} paused/failed (${errorCode})`);
      await this.queue.updateOwned(lease, {
        status: 'failed',
        submissionState: definitiveFailure ? 'failed' : acceptedId ? 'accepted' : 'unknown',
        leaseToken: null, leaseUntil: null, workerId: null,
        finishedAt: new Date(),
        errorCode,
        errorMsg: definitiveFailure ? '图片任务未能完成，未结算生成积分；请检查资料或服务配置' : acceptedId ? '原任务查询或交付中断，供应商 ID 已保留；请恢复原任务查询，勿重复生成，积分预占保留' : '上游提交结果未知，已停止自动重试并保留积分；请联系管理员核对，勿重复生成',
      });
      if (definitiveFailure && dbJob.creditHoldId) await this.billing.revertHold(dbJob.creditHoldId, 'job_failed');
    } finally { clearInterval(heartbeat); }
  }

  /**
   * 把单个 provider 输出 mirror 到我们自己的 bucket。
   *   - 成功:storageUrl=s3://...,cdnUrl=public 永久 URL,metadata 里留 originalUrl 做溯源
   *   - 失败:保留原始 URL 做兜底(用户至少在临时 URL 过期前能看到图),
   *           metadata.mirrorError 记录原因,后续可以用补偿 job 重试
   */
  private async mirrorOutput(
    out: GeneratedOutput,
    tenantId: string,
    jobId: string,
    leaseToken: string,
    index: number,
  ): Promise<{
    cdnUrl: string;
    storageUrl: string;
    mimeType: string;
    width: number;
    height: number;
    durationMs?: number;
    metadata: Record<string, unknown>;
  }> {
    // A stale in-flight upload cannot overwrite a newer lease's delivered
    // object. Unreferenced objects from rolled-back leases need storage GC.
    const key = `generated/${tenantId}/jobs/${jobId}/${leaseToken}/${index}.${extFromMime(out.mimeType)}`;
    try {
      const mirrored = await this.storage.mirrorFromUrl({
        sourceUrl: out.url,
        key,
        mimeType: out.mimeType,
      });
      return {
        cdnUrl: mirrored.publicUrl,
        storageUrl: mirrored.s3Uri,
        mimeType: mirrored.mimeType || out.mimeType,
        width: out.width,
        height: out.height,
        durationMs: out.durationMs,
        metadata: {
          ...(out.metadata ?? {}),
          temporarySource: false,
          storageStatus: 'mirrored',
          degraded: false,
          originalUrl: out.url,
          mirroredBytes: mirrored.size,
        },
      };
    } catch (err: any) {
      // Vendor links can contain signed credentials; keep them in the owned
      // asset record for display, never in infrastructure error logs.
      this.logger.warn(`[job ${jobId}] mirror failed; output is available only at its temporary provider URL`);
      return {
        cdnUrl: out.url,
        storageUrl: out.url,
        mimeType: out.mimeType,
        width: out.width,
        height: out.height,
        durationMs: out.durationMs,
        metadata: {
          ...(out.metadata ?? {}),
          temporarySource: true,
          storageStatus: 'external_only',
          degraded: true,
          originalUrl: out.url,
          mirrorError: err?.message ?? String(err),
        },
      };
    }
  }
}

function extFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('webp')) return 'webp';
  if (m.includes('gif')) return 'gif';
  if (m.includes('mp4')) return 'mp4';
  if (m.includes('webm')) return 'webm';
  if (m.includes('quicktime')) return 'mov';
  return 'bin';
}
