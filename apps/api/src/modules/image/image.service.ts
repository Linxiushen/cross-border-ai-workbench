import { Inject, Injectable, Logger, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import {
  IMAGE_PROVIDER,
  ImageGenerationProvider,
  FeatureCode,
} from './providers/image-provider.interface';
import { CreateImageJobDto } from './dto/create-job.dto';
import { ImageExecutor } from './image.worker';

@Injectable()
export class ImageService {
  private readonly logger = new Logger(ImageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly executor: ImageExecutor,
    @Inject(IMAGE_PROVIDER) private readonly provider: ImageGenerationProvider,
  ) {}

  async createJob(tenantId: string, userId: string, dto: CreateImageJobDto) {
    const unitCost = await this.billing.getPricing(dto.featureCode);
    const count = dto.count ?? this.defaultCount(dto.featureCode);
    const totalCost = unitCost * count;

    const job = await this.prisma.imageJob.create({
      data: {
        tenantId,
        userId,
        featureCode: dto.featureCode,
        templateId: dto.templateId,
        inputs: { ...dto.inputs, count } as any,
        priority: await this.resolvePriority(tenantId),
        status: 'queued',
      },
    });

    const { holdId } = await this.billing.createHold(tenantId, totalCost, 'image_job', job.id);
    await this.prisma.imageJob.update({ where: { id: job.id }, data: { creditHoldId: holdId } });

    setImmediate(() => {
      this.executor.execute(job.id).catch((err) => {
        this.logger.error(`Background execution failed for ${job.id}: ${err?.message}`);
      });
    });

    this.logger.log(`Job ${job.id} queued in-process (${dto.featureCode}, ${totalCost} credits)`);

    return {
      jobId: job.id,
      estimatedCredits: totalCost,
      estimatedSeconds: this.provider.estimateSeconds(dto.featureCode as FeatureCode),
      status: job.status,
    };
  }

  async getJob(tenantId: string, jobId: string) {
    const job = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    if (!job) throw new NotFoundException('job not found');
    if (job.tenantId !== tenantId) throw new ForbiddenException('cross-tenant access denied');
    const outputs = job.outputAssetIds.length
      ? await this.prisma.asset.findMany({ where: { id: { in: job.outputAssetIds } } })
      : [];
    return { ...job, outputs };
  }

  async listJobs(tenantId: string, status?: string) {
    return this.prisma.imageJob.findMany({
      where: { tenantId, ...(status ? { status: status as any } : {}) },
      orderBy: { queuedAt: 'desc' },
      take: 50,
    });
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
