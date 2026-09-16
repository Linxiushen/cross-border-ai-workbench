import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import { StorageService } from '../storage/storage.service';
import {
  IMAGE_PROVIDER,
  ImageGenerationProvider,
  FeatureCode,
  GeneratedOutput,
} from './providers/image-provider.interface';

@Injectable()
export class ImageExecutor {
  private readonly logger = new Logger(ImageExecutor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly storage: StorageService,
    @Inject(IMAGE_PROVIDER) private readonly provider: ImageGenerationProvider,
  ) {}

  async execute(jobId: string) {
    const dbJob = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    if (!dbJob) {
      this.logger.error(`Job ${jobId} not found`);
      return;
    }

    await this.prisma.imageJob.update({
      where: { id: jobId },
      data: { status: 'running', startedAt: new Date(), workerId: 'in-process' },
    });

    try {
      const result = await this.provider.generate({
        jobId,
        featureCode: dbJob.featureCode as FeatureCode,
        inputs: dbJob.inputs as any,
      });

      // ── Mirror 外部 CDN(kie.ai 临时链接、Flux 的 bfl 链接等)到我们自己的
      //    MinIO/S3,这样过期了用户的 Asset 还能拿到图。
      //    失败则保留外部 URL 兜底,不让整个 job 跪。
      const mirrored = await Promise.all(
        result.outputs.map((out) => this.mirrorOutput(out, dbJob.tenantId, jobId)),
      );

      const assets = await Promise.all(
        mirrored.map((m) =>
          this.prisma.asset.create({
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
          }),
        ),
      );

      await this.prisma.imageJob.update({
        where: { id: jobId },
        data: {
          status: 'done',
          finishedAt: new Date(),
          outputAssetIds: assets.map((a) => a.id),
        },
      });

      if (dbJob.creditHoldId) await this.billing.commitHold(dbJob.creditHoldId);
      this.logger.log(`Job ${jobId} done (${assets.length} outputs)`);
    } catch (err: any) {
      this.logger.error(`Job ${jobId} failed: ${err.message}`, err.stack);
      await this.prisma.imageJob.update({
        where: { id: jobId },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          errorCode: err.code ?? 'PROVIDER_ERROR',
          errorMsg: err.message,
        },
      });
      if (dbJob.creditHoldId) await this.billing.revertHold(dbJob.creditHoldId, 'job_failed');
    }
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
  ): Promise<{
    cdnUrl: string;
    storageUrl: string;
    mimeType: string;
    width: number;
    height: number;
    durationMs?: number;
    metadata: Record<string, unknown>;
  }> {
    const filename = deriveFilename(out.url, out.mimeType);
    const key = this.storage.buildKey(tenantId, 'generated', filename);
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
          originalUrl: out.url,
          mirroredBytes: mirrored.size,
        },
      };
    } catch (err: any) {
      this.logger.warn(
        `[job ${jobId}] mirror failed for ${out.url}: ${err?.message ?? err} — falling back to original URL`,
      );
      return {
        cdnUrl: out.url,
        storageUrl: out.url,
        mimeType: out.mimeType,
        width: out.width,
        height: out.height,
        durationMs: out.durationMs,
        metadata: {
          ...(out.metadata ?? {}),
          originalUrl: out.url,
          mirrorError: err?.message ?? String(err),
        },
      };
    }
  }
}

/**
 * 从 provider URL 推一个合理的本地文件名(只保留尾段 + 扩展名)。
 * kie.ai 返回的形如 https://tempfile.aiquickdraw.com/xxx/yyy.png,直接拿尾段最安全。
 */
function deriveFilename(url: string, mimeType: string): string {
  try {
    const u = new URL(url);
    const tail = u.pathname.split('/').filter(Boolean).pop() || '';
    if (tail && /\.[a-zA-Z0-9]{2,5}$/.test(tail)) return tail;
    if (tail) return `${tail}.${extFromMime(mimeType)}`;
  } catch {
    // url 不合法就直接走默认
  }
  return `out_${Date.now().toString(36)}.${extFromMime(mimeType)}`;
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
