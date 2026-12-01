import { Inject, Injectable, Logger, NotFoundException, ForbiddenException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import {
  IMAGE_PROVIDER,
  ImageGenerationProvider,
  FeatureCode,
} from './providers/image-provider.interface';
import { CreateImageJobDto } from './dto/create-job.dto';
import { ImageScheduler } from './image.scheduler';
import { WorkstationProjectsService } from '../workstation-projects/workstation-projects.service';

@Injectable()
export class ImageService {
  private readonly logger = new Logger(ImageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly scheduler: ImageScheduler,
    @Inject(IMAGE_PROVIDER) private readonly provider: ImageGenerationProvider,
    private readonly projects: WorkstationProjectsService,
  ) {}

  async createJob(tenantId: string, userId: string, dto: CreateImageJobDto) {
    const task = dto.taskId ? await this.projects.assertTaskAccess(tenantId, userId, dto.taskId) : null;
    if (task && !['ready', 'review', 'running'].includes(task.status)) throw new ConflictException('请先确认方案，或创建修订版本后再生成图片');
    if (task && this.provider.name === 'mock') throw new BadRequestException('交付任务需要真实图片服务；当前为演示模式，请配置图片供应商');
    const unitCost = await this.billing.getPricing(dto.featureCode);
    const count = dto.count ?? (dto.inputs.count as number | undefined) ?? this.defaultCount(dto.featureCode);
    if (!Number.isInteger(count) || count < 1 || count > 12) throw new BadRequestException('图片数量必须为 1–12');
    // Internal linkage cannot be supplied through the untyped inputs object.
    const { _workstationTaskId: _ignored, ...inputs } = dto.inputs;
    let sourceImageUrls = inputs.sourceImageUrls as string[] | undefined;
    if (!sourceImageUrls?.length && task?.project.sourceAssetIds.length) {
      const assets = await this.prisma.asset.findMany({ where: { id: { in: task.project.sourceAssetIds }, tenantId, userId, moderationStatus: 'passed', mimeType: { startsWith: 'image/' } } });
      sourceImageUrls = assets.map((asset) => asset.cdnUrl).filter((url): url is string => !!url);
    }
    if (sourceImageUrls !== undefined) {
      if (!Array.isArray(sourceImageUrls) || sourceImageUrls.length > 12 || sourceImageUrls.some((url) => typeof url !== 'string')) throw new BadRequestException('商品原图格式无效');
      const owned = await this.prisma.asset.findMany({ where: { tenantId, userId, moderationStatus: 'passed', mimeType: { startsWith: 'image/' }, cdnUrl: { in: sourceImageUrls } }, select: { cdnUrl: true } });
      const urls = new Set(owned.map((asset) => asset.cdnUrl));
      if (sourceImageUrls.some((url) => !urls.has(url))) throw new ForbiddenException('商品原图必须来自本人已审核的素材');
    }
    const safeInputs = { ...inputs, ...(sourceImageUrls ? { sourceImageUrls } : {}), count };
    await this.provider.validateRequest?.({ jobId: 'preflight', featureCode: dto.featureCode, inputs: safeInputs as any });
    const totalCost = unitCost * count;

    const jobData = {
      tenantId,
      userId,
      featureCode: dto.featureCode,
      templateId: dto.templateId,
      inputs: { ...safeInputs, ...(task ? { _workstationTaskId: task.id } : {}) } as any,
      providerName: this.provider.name,
      priority: await this.resolvePriority(tenantId),
      status: 'queued' as const,
      submissionState: 'not_submitted',
    };
    const job = task
      ? await this.projects.createTaskImageJob(tenantId, userId, task.id, jobData)
      : await this.prisma.imageJob.create({ data: jobData });

    let newHoldId: string | undefined;
    try {
      const { holdId } = await this.billing.createHold(tenantId, totalCost, 'image_job', job.id);
      newHoldId = holdId;
      await this.prisma.imageJob.update({ where: { id: job.id }, data: { creditHoldId: holdId } });
    } catch (error) {
      if (newHoldId) await this.billing.revertHold(newHoldId, 'job_dispatch_failed').catch(() => this.logger.error(`Job ${job.id} credit hold release requires reconciliation`));
      await this.prisma.imageJob.update({ where: { id: job.id }, data: { status: 'failed', errorCode: 'BILLING_HOLD_FAILED', errorMsg: '积分预占失败，未提交供应商', finishedAt: new Date() } });
      throw error;
    }

    this.scheduler.wake();
    this.logger.log(`Job ${job.id} persisted in image queue (${dto.featureCode}, ${totalCost} credits)`);

    return {
      jobId: job.id,
      estimatedCredits: totalCost,
      estimatedSeconds: this.provider.estimateSeconds(dto.featureCode as FeatureCode),
      status: job.status,
    };
  }

  async providerStatus() {
    const health = await this.provider.healthCheck?.() ?? { ok: true };
    return { provider: this.provider.name, demo: this.provider.name === 'mock', configured: health.ok, detail: health.detail, features: this.provider.capabilities.features };
  }

  /** Query an accepted LinkFox handle without a second generation POST. */
  async reconcile(tenantId: string, userId: string, jobId: string) {
    const job = await this.prisma.imageJob.findFirst({ where: { id: jobId, tenantId, userId } });
    if (!job) throw new NotFoundException('图片任务不存在');
    if (job.status !== 'failed' || job.outputAssetIds?.length || job.providerName !== 'linkfox' || this.provider.name !== 'linkfox' || !job.providerTaskId) throw new ConflictException('仅支持查询失败且已保留 LinkFox ID 的原任务');
    await this.provider.validateRequest?.({ jobId, featureCode: job.featureCode as FeatureCode, inputs: job.inputs as any, providerTaskId: job.providerTaskId, providerName: job.providerName });
    // Null the linkage while preparing billing: a periodic worker must not
    // claim the row between the CAS and the final hold assignment.
    const claimed = await this.prisma.imageJob.updateMany({ where: { id: jobId, tenantId, userId, status: 'failed', providerTaskId: job.providerTaskId }, data: { status: 'queued', creditHoldId: null, submissionState: 'accepted', leaseToken: null, leaseUntil: null, errorCode: null, errorMsg: null, finishedAt: null, queuedAt: new Date() } });
    if (claimed.count !== 1) throw new ConflictException('此任务已被其他请求接管，请刷新');
    let newHoldId: string | undefined;
    try {
      const oldHold = job.creditHoldId ? await this.prisma.creditHold.findUnique({ where: { id: job.creditHoldId } }) : null;
      let holdId: string;
      if (oldHold && ['held', 'committed'].includes(oldHold.status)) holdId = oldHold.id;
      else {
        holdId = (await this.billing.createHold(tenantId, await this.billing.getPricing(job.featureCode) * ((job.inputs as any).count || 1), 'image_job', job.id)).holdId;
        newHoldId = holdId;
      }
      await this.prisma.imageJob.update({ where: { id: jobId }, data: { creditHoldId: holdId } });
      this.scheduler.wake();
      return { jobId, status: 'queued', providerTaskId: job.providerTaskId, resubmitted: false };
    } catch (error) {
      if (newHoldId) await this.billing.revertHold(newHoldId, 'reconciliation_dispatch_failed').catch(() => this.logger.error(`Job ${jobId} credit hold release requires reconciliation`));
      await this.prisma.imageJob.update({ where: { id: jobId }, data: { status: 'failed', creditHoldId: job.creditHoldId, errorCode: 'RECONCILE_PREFLIGHT_FAILED', errorMsg: '原任务查询未能启动；未重新提交供应商' } });
      throw error;
    }
  }

  async getJob(tenantId: string, jobId: string, userId?: string) {
    const job = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('job not found');
    if (job.tenantId !== tenantId || (userId && job.userId !== userId)) throw new ForbiddenException('cross-owner access denied');
    const outputs = job.outputAssetIds.length
      ? await this.prisma.asset.findMany({ where: { tenantId, ...(userId ? { userId } : {}), id: { in: job.outputAssetIds } } })
      : [];
    const { leaseToken: _leaseToken, workerId: _workerId, ...visible } = job;
    return { ...visible, outputs };
  }

  async listJobs(tenantId: string, status?: string, userId?: string) {
    const jobs = await this.prisma.imageJob.findMany({
      where: { tenantId, ...(userId ? { userId } : {}), ...(status ? { status: status as any } : {}) },
      orderBy: { queuedAt: 'desc' },
      take: 50,
    });
    return jobs.map(({ leaseToken: _leaseToken, workerId: _workerId, ...visible }) => visible);
  }

  private defaultCount(code: string): number {
    if (code === 'v01_ai_model') return 4;
    if (code.startsWith('v12')) return 1;
    return 1;
  }

  private async resolvePriority(tenantId: string): Promise<number> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    const map: Record<string, number> = {
      enterprise: 100,
      team_flag: 90,
      team_high: 80,
      team_std: 70,
      pro: 60,
      basic: 50,
      free: 10,
    };
    return map[tenant?.plan ?? 'free'] ?? 10;
  }
}
