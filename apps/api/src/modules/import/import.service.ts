import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StorageService } from '../storage/storage.service';
import { parseCsv } from './parsers';

@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 接收一个 asset id（前端已上传 CSV 到 MinIO），创建 import job + 异步处理 */
  async startImport(opts: { tenantId: string; userId: string; assetId: string }) {
    const asset = await this.prisma.asset.findUnique({ where: { id: opts.assetId } });
    if (!asset) throw new NotFoundException('asset not found');
    if (asset.tenantId !== opts.tenantId) throw new BadRequestException('cross-tenant');
    if (!asset.mimeType.includes('csv') && !asset.mimeType.includes('text') && !asset.mimeType.includes('octet')) {
      throw new BadRequestException(`unsupported mime: ${asset.mimeType}`);
    }

    const filename = (asset.metadata as any)?.originalFilename ?? 'upload.csv';
    const job = await this.prisma.importJob.create({
      data: {
        tenantId: opts.tenantId,
        userId: opts.userId,
        assetId: opts.assetId,
        source: 'generic_csv',
        filename,
        status: 'pending',
      },
    });

    // 异步执行
    setImmediate(() => this.run(job.id).catch((e) => this.logger.error(`Import ${job.id} failed: ${e.message}`)));
    return { jobId: job.id };
  }

  async getJob(tenantId: string, jobId: string) {
    const j = await this.prisma.importJob.findUnique({ where: { id: jobId } });
    if (!j || j.tenantId !== tenantId) throw new NotFoundException();
    return j;
  }

  async listJobs(tenantId: string) {
    return this.prisma.importJob.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  private async run(jobId: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id: jobId } });
    if (!job || !job.assetId) return;

    await this.prisma.importJob.update({ where: { id: jobId }, data: { status: 'parsing' } });

    const asset = await this.prisma.asset.findUnique({ where: { id: job.assetId } });
    if (!asset) {
      await this.fail(jobId, 'asset disappeared');
      return;
    }

    // 直接从 storage 拉文件内容（生产用 streaming）
    const key = (asset.metadata as any)?.key;
    const readUrl = await this.storage.createReadUrl(key);
    const res = await fetch(readUrl);
    if (!res.ok) {
      await this.fail(jobId, `failed to fetch asset: ${res.status}`);
      return;
    }
    const content = await res.text();
    const result = parseCsv(content);

    await this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: 'importing',
        source: result.format,
        totalRows: result.totalRows,
        errors: result.errors.slice(0, 50) as any,
      },
    });

    // 批量写入 imported_products（按批 100 条）
    const tenantId = job.tenantId;
    const batch = 100;
    let imported = 0;
    let failed = result.errors.length;
    for (let i = 0; i < result.rows.length; i += batch) {
      const chunk = result.rows.slice(i, i + batch);
      try {
        await this.prisma.importedProduct.createMany({
          data: chunk.map((r) => ({
            tenantId,
            importJobId: jobId,
            externalId: r.externalId,
            source: result.format,
            title: r.title,
            sku: r.sku,
            price: r.price as any,
            currency: r.currency,
            inventory: r.inventory,
            imageUrl: r.imageUrl,
            raw: r.raw as any,
          })),
          skipDuplicates: true,
        });
        imported += chunk.length;
      } catch (e: any) {
        failed += chunk.length;
        this.logger.warn(`Batch insert failed at row ${i}: ${e.message}`);
      }
      await this.prisma.importJob.update({
        where: { id: jobId },
        data: { importedRows: imported },
      });
    }

    await this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        status: 'done',
        importedRows: imported,
        failedRows: failed,
        finishedAt: new Date(),
      },
    });
    this.logger.log(`Import ${jobId} done: ${imported}/${result.totalRows} (${result.format})`);
  }

  private async fail(jobId: string, message: string) {
    await this.prisma.importJob.update({
      where: { id: jobId },
      data: { status: 'failed', errors: [{ row: 0, message }] as any, finishedAt: new Date() },
    });
  }
}
