import { Injectable, NotFoundException, ForbiddenException, BadRequestException, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StorageService } from '../storage/storage.service';
import { canonicalMime, isAllowedMime, SUPPORTED_HINT } from './file-types';
import { MAX_UPLOAD_BYTES } from './upload-limits';

@Injectable()
export class AssetService {
  private readonly logger = new Logger(AssetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async createUploadIntent(opts: {
    tenantId: string;
    userId: string;
    filename: string;
    mimeType: string;
    sizeBytes?: number;
  }) {
    if (opts.sizeBytes !== undefined && (!Number.isSafeInteger(opts.sizeBytes) || opts.sizeBytes < 1 || opts.sizeBytes > MAX_UPLOAD_BYTES)) {
      throw new BadRequestException(`File too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB)`);
    }
    const mime = canonicalMime(opts.filename, opts.mimeType);
    if (!isAllowedMime(mime)) throw new BadRequestException(`不支持的文件类型。支持：${SUPPORTED_HINT}`);

    const key = this.storage.buildKey(opts.tenantId, 'upload', opts.filename);
    const presign = await this.storage.createUploadUrl({ key, mimeType: mime, contentLength: opts.sizeBytes });

    const asset = await this.prisma.asset.create({
      data: {
        tenantId: opts.tenantId,
        userId: opts.userId,
        kind: 'upload',
        mimeType: mime,
        sizeBytes: opts.sizeBytes ? BigInt(opts.sizeBytes) : null,
        storageUrl: `s3://${this.storage.bucket}/${key}`,
        cdnUrl: presign.publicUrl,
        metadata: { key, originalFilename: opts.filename } as any,
        moderationStatus: 'pending',
      },
    });

    this.logger.log(`Upload intent created: asset=${asset.id} key=${key}`);

    return {
      assetId: asset.id,
      uploadUrl: presign.uploadUrl,
      publicUrl: presign.publicUrl,
      expiresIn: presign.expiresIn,
      headers: { 'Content-Type': mime },
    };
  }

  async confirmUpload(tenantId: string, assetId: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException('asset not found');
    if (asset.tenantId !== tenantId) throw new ForbiddenException('cross-tenant access denied');
    if (asset.kind !== 'upload') throw new BadRequestException('only upload assets can be confirmed');

    const key = (asset.metadata as any)?.key;
    if (!key) throw new BadRequestException('asset has no storage key');

    const head = await this.storage.headObject(key);
    if (!head) throw new BadRequestException('object not yet uploaded to storage');
    if (!Number.isSafeInteger(head.size) || head.size < 1 || head.size > MAX_UPLOAD_BYTES) {
      throw new BadRequestException('Stored file is empty or exceeds the 50 MB limit');
    }
    if (asset.sizeBytes != null && BigInt(head.size) !== asset.sizeBytes) {
      throw new BadRequestException('Stored file size does not match the upload intent');
    }
    const storedMime = (head.contentType ?? '').split(';')[0].trim().toLowerCase();
    if (storedMime !== asset.mimeType || !isAllowedMime(storedMime)) {
      throw new BadRequestException('Stored content type does not match the upload intent');
    }

    const updated = await this.prisma.asset.update({
      where: { id: assetId },
      data: {
        sizeBytes: BigInt(head.size),
        moderationStatus: 'passed',
      },
    });

    return {
      id: updated.id,
      cdnUrl: updated.cdnUrl,
      sizeBytes: head.size,
      mimeType: updated.mimeType,
    };
  }

  /**
   * 直传：服务端直接收文件 buffer → 落 S3/MinIO → 返回公网 URL。
   * 用于 branding logo/favicon 等"小图直传"场景(前端不走 presign 两步)。
   */
  async uploadDirect(opts: {
    tenantId: string;
    userId: string;
    buffer: Buffer;
    mimeType: string;
    originalName: string;
    scope?: string;
  }) {
    if (!opts.buffer || opts.buffer.length === 0) throw new BadRequestException('empty file');
    if (opts.buffer.length > MAX_UPLOAD_BYTES) {
      throw new BadRequestException(`文件过大（最大 ${MAX_UPLOAD_BYTES / 1024 / 1024} MB）`);
    }
    // 规范化 MIME：扩展名优先（浏览器 MIME 不可靠，详见 file-types.ts），再按白名单校验。
    // 这样 .csv(被报成 vnd.ms-excel) / .md(空 MIME) / .xlsx(office 长 MIME) 都能正确放行，
    // 同时存库用规范 MIME，下游附件抽取(agent.service)才能据此正确解析。
    const mime = canonicalMime(opts.originalName, opts.mimeType);
    if (!isAllowedMime(mime)) {
      throw new BadRequestException(`不支持的文件类型（${opts.mimeType || '未知'} / ${opts.originalName}）。支持：${SUPPORTED_HINT}`);
    }

    const key = this.storage.buildKey(opts.tenantId, 'upload', opts.originalName || (opts.scope ?? 'file'));
    const put = await this.storage.putObject({ key, body: opts.buffer, contentType: mime });

    const asset = await this.prisma.asset.create({
      data: {
        tenantId: opts.tenantId,
        userId: opts.userId,
        kind: 'upload',
        mimeType: mime,
        sizeBytes: BigInt(put.size),
        storageUrl: put.s3Uri,
        cdnUrl: put.publicUrl,
        metadata: { key, originalFilename: opts.originalName, scope: opts.scope ?? null, browserMime: opts.mimeType ?? null } as any,
        moderationStatus: 'passed',
      },
    });
    this.logger.log(`Direct upload: asset=${asset.id} key=${key} mime=${mime} scope=${opts.scope ?? '-'}`);
    return {
      assetId: asset.id,
      publicUrl: put.publicUrl,
      url: put.publicUrl,
      mimeType: mime,
      sizeBytes: put.size,
    };
  }

  async getAsset(tenantId: string, assetId: string) {
    const asset = await this.prisma.asset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException('asset not found');
    if (asset.tenantId !== tenantId) throw new ForbiddenException();
    return asset;
  }

  async listAssets(tenantId: string, kind?: 'upload' | 'generated', limit = 50) {
    return this.prisma.asset.findMany({
      where: { tenantId, ...(kind ? { kind } : {}) },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
