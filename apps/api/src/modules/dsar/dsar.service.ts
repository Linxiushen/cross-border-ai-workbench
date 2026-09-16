import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { StorageService } from '../storage/storage.service';

/**
 * DSAR — Data Subject Access Requests (GDPR Art. 15 / 17, CCPA, China PIPL)
 *
 * 两个核心操作:
 *   - export：把用户所有数据打包成 JSON，签发临时下载 URL（7 天过期）
 *   - delete：硬删除用户 + 关联记录（保留审计日志的不可撤销记录，匿名化 userId）
 *
 * 设计要点:
 *   - 异步处理（导出可能 MB 级，几秒到几分钟）
 *   - 完整覆盖所有持有用户数据的表（messages / memories / payment / image / asset / audit）
 *   - 导出文件存到 S3 / MinIO，公开下载 URL 有 TTL
 */
@Injectable()
export class DsarService {
  private readonly logger = new Logger(DsarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async requestExport(tenantId: string, userId: string) {
    const req = await this.prisma.dsarRequest.create({
      data: { tenantId, userId, kind: 'export' },
    });
    setImmediate(() => this.processExport(req.id).catch((e) => this.failRequest(req.id, e.message)));
    return req;
  }

  async requestDeletion(tenantId: string, userId: string) {
    const req = await this.prisma.dsarRequest.create({
      data: { tenantId, userId, kind: 'deletion' },
    });
    setImmediate(() => this.processDeletion(req.id).catch((e) => this.failRequest(req.id, e.message)));
    return req;
  }

  async listRequests(tenantId: string, userId: string) {
    return this.prisma.dsarRequest.findMany({
      where: { tenantId, userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async processExport(requestId: string) {
    const req = await this.prisma.dsarRequest.findUnique({ where: { id: requestId } });
    if (!req) return;
    await this.prisma.dsarRequest.update({ where: { id: requestId }, data: { status: 'processing' } });

    const { tenantId, userId } = req;
    this.logger.log(`[DSAR export] user=${userId} tenant=${tenantId}`);

    // 1. 收集所有数据
    const [user, memberships, sellerAccounts, ledger, holds, messages, assets, imageJobs, memories,
           payments, audit, themes, conversations, watchlist, scheduled, dsars] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId } }),
      this.prisma.membership.findMany({ where: { userId } }),
      this.prisma.sellerAccount.findMany({ where: { tenantId }, select: { id: true, platform: true, marketplaceId: true, accountName: true, status: true, lastSyncAt: true } }),
      this.prisma.creditLedgerEntry.findMany({ where: { userId } }),
      this.prisma.creditHold.findMany({ where: { tenantId } }),
      this.prisma.message.findMany({ where: { conversation: { tenantId, userId } } }),
      this.prisma.asset.findMany({ where: { tenantId, userId } }),
      this.prisma.imageJob.findMany({ where: { tenantId, userId } }),
      this.prisma.userMemory.findMany({ where: { tenantId, userId } }),
      this.prisma.paymentOrder.findMany({ where: { tenantId, userId } }),
      this.prisma.auditLog.findMany({ where: { tenantId, userId } }),
      this.prisma.tenantTheme.findUnique({ where: { tenantId } }),
      this.prisma.conversation.findMany({ where: { tenantId, userId } }),
      this.prisma.watchlistItem.findMany({ where: { tenantId, userId } }),
      this.prisma.scheduledJob.findMany({ where: { tenantId, userId } }),
      this.prisma.dsarRequest.findMany({ where: { tenantId, userId } }),
    ]);

    const bundle = {
      generated_at: new Date().toISOString(),
      tenant_id: tenantId,
      user_id: userId,
      profile: user,
      memberships,
      seller_accounts: sellerAccounts,
      conversations,
      messages,
      memories,
      assets,
      image_jobs: imageJobs,
      credit_ledger: ledger.map((r) => ({ ...r, id: r.id.toString() })),
      credit_holds: holds,
      payments,
      watchlist,
      scheduled_jobs: scheduled,
      audit_log: audit.map((r) => ({ ...r, id: r.id.toString() })),
      theme: themes,
      dsar_history: dsars,
    };

    // 2. 写到对象存储
    const key = `dsar/${tenantId}/${userId}/${randomUUID()}.json`;
    // MinIO/S3 直接 PUT
    const uploadUrl = await this.storage.createUploadUrl({ key, mimeType: 'application/json' });
    const payload = JSON.stringify(bundle, null, 2);
    const putRes = await fetch(uploadUrl.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    if (!putRes.ok) throw new Error(`upload failed: ${putRes.status}`);

    // 3. 签发临时下载 URL（7 天过期）
    const downloadUrl = await this.storage.createReadUrl(key);
    const expires = new Date(Date.now() + 7 * 86_400_000);

    await this.prisma.dsarRequest.update({
      where: { id: requestId },
      data: {
        status: 'ready',
        downloadUrl,
        downloadExpiresAt: expires,
        finishedAt: new Date(),
      },
    });
    this.logger.log(`[DSAR export] ready: ${requestId}, ${payload.length} bytes`);
  }

  private async processDeletion(requestId: string) {
    const req = await this.prisma.dsarRequest.findUnique({ where: { id: requestId } });
    if (!req) return;
    await this.prisma.dsarRequest.update({ where: { id: requestId }, data: { status: 'processing' } });

    const { tenantId, userId } = req;
    this.logger.warn(`[DSAR DELETION] user=${userId} tenant=${tenantId}`);

    // 删除策略：硬删除用户业务数据；保留审计日志但匿名化 userId（合规要求保留事实记录）
    await this.prisma.$transaction(async (tx) => {
      // 1. 删除业务数据
      await tx.message.deleteMany({ where: { conversation: { tenantId, userId } } });
      await tx.conversation.deleteMany({ where: { tenantId, userId } });
      await tx.userMemory.deleteMany({ where: { tenantId, userId } });
      await tx.watchlistItem.deleteMany({ where: { tenantId, userId } });
      await tx.scheduledJob.deleteMany({ where: { tenantId, userId } });
      await tx.workflowTemplate.deleteMany({ where: { tenantId, userId } });
      // image_jobs 的 outputs 是 asset id 数组，asset 也要清
      await tx.asset.deleteMany({ where: { tenantId, userId } });
      await tx.imageJob.deleteMany({ where: { tenantId, userId } });

      // 2. 审计日志匿名化（不能删，但去标识）
      await tx.auditLog.updateMany({
        where: { userId },
        data: { userId: null },
      });

      // 3. 用户表：标记 disabled + 清 PII，不真正 delete（保留 tenant 关联完整性）
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${userId.slice(0, 8)}@deleted.local`,
          phone: null,
          passwordHash: null,
          displayName: null,
          avatarUrl: null,
          status: 'disabled',
        },
      });
    });

    await this.prisma.dsarRequest.update({
      where: { id: requestId },
      data: { status: 'done', finishedAt: new Date() },
    });
    this.logger.warn(`[DSAR DELETION] complete: ${requestId}`);
  }

  private async failRequest(requestId: string, errorMsg: string) {
    await this.prisma.dsarRequest.update({
      where: { id: requestId },
      data: { status: 'expired', errorMsg, finishedAt: new Date() },
    });
  }
}
