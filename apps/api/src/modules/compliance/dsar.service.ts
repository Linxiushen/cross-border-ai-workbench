import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';

const DSAR_DUE_DAYS = 30; // GDPR 法定 30 天

/**
 * DSAR (Data Subject Access Request) 服务 —— GDPR/CCPA 数据主体权利.
 *
 * 三种请求:
 *   - export: 收集该 subject 的所有个人数据 → JSON 包（数据可携带权）
 *   - delete: 删除/匿名化所有个人数据（被遗忘权）
 *   - rectify: 更正
 *
 * 流程: received → verifying（验证身份）→ processing → completed
 * 法定 30 天内必须完成；cron 监控超期 DSAR 告警。
 *
 * 关键: 跨多张表收集/删除（contacts / orders / conversations / memories / consent...），
 * 删除时优先匿名化（保留聚合统计的完整性）而非物理删除。
 */
@Injectable()
export class DsarService {
  private readonly logger = new Logger(DsarService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(input: { tenantId: string; subjectEmail: string; type: 'export' | 'delete' | 'rectify'; reason?: string; requestedBy: string }) {
    const subjectEmail = input.subjectEmail.trim().toLowerCase();
    // 关联到 user（如果是平台用户）
    const user = await this.prisma.user.findFirst({
      where: { tenantId: input.tenantId, email: subjectEmail },
      select: { id: true },
    });
    return this.prisma.complianceDsarRequest.create({
      data: {
        tenantId: input.tenantId,
        subjectEmail,
        subjectUserId: user?.id ?? null,
        type: input.type,
        reason: input.reason,
        requestedBy: input.requestedBy,
        dueAt: new Date(Date.now() + DSAR_DUE_DAYS * 86400_000),
        status: 'received',
      },
    });
  }

  list(tenantId: string) {
    return this.prisma.complianceDsarRequest.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async get(tenantId: string, id: string) {
    const r = await this.prisma.complianceDsarRequest.findFirst({ where: { id, tenantId } });
    if (!r) throw new NotFoundException('DSAR request not found');
    return r;
  }

  /**
   * 执行 export —— 收集 subject 在各表的数据打包成 JSON。
   * 生产应写到 S3 加密 + presigned URL；这里把 summary 写回 affectedSummary，全量数据可由调用方落盘。
   */
  async processExport(tenantId: string, id: string): Promise<{ data: Record<string, any>; summary: Record<string, number> }> {
    const req = await this.get(tenantId, id);

    const email = req.subjectEmail;
    const data: Record<string, any> = {};
    const summary: Record<string, number> = {};

    // user 记录
    if (req.subjectUserId) {
      data.user = await this.getOwnedSubjectUser(tenantId, req.subjectUserId, email);
      summary.user = 1;
    }

    await this.updateRequest(tenantId, id, { status: 'processing' });

    if (req.subjectUserId) {
      // 对话 + 消息
      const convs = await this.prisma.conversation.findMany({ where: { tenantId, userId: req.subjectUserId }, select: { id: true, title: true, createdAt: true } });
      data.conversations = convs;
      summary.conversations = convs.length;

      // 长期记忆
      const mems = await this.prisma.userMemory.findMany({ where: { tenantId, userId: req.subjectUserId }, select: { key: true, value: true, category: true } });
      data.memories = mems;
      summary.memories = mems.length;
    }

    // email contacts (按 email 匹配)
    const contacts = await this.prisma.emailContact.findMany({ where: { tenantId, email } });
    data.emailContacts = contacts;
    summary.emailContacts = contacts.length;

    // amazon orders (买家邮箱)
    const orders = await this.prisma.amazonOrder.findMany({
      where: { account: { tenantId }, buyerEmail: email },
      select: { amazonOrderId: true, purchaseDate: true, amountCents: true, buyerName: true },
      take: 1000,
    });
    data.amazonOrders = orders;
    summary.amazonOrders = orders.length;

    // consent records
    const consents = await this.prisma.consentRecord.findMany({ where: { tenantId, email } });
    data.consentRecords = consents;
    summary.consentRecords = consents.length;

    await this.updateRequest(tenantId, id, { status: 'completed', completedAt: new Date(), affectedSummary: summary as any });
    return { data, summary };
  }

  /**
   * 执行 delete —— 匿名化优先（保留聚合行但抹掉 PII）。
   * 物理删除：memories / contacts / consent。匿名化：orders.buyerEmail/buyerName，user.email 改 hash。
   */
  async processDelete(tenantId: string, id: string): Promise<{ summary: Record<string, number> }> {
    const req = await this.get(tenantId, id);
    if (req.type !== 'delete') throw new BadRequestException('not a delete request');

    const email = req.subjectEmail;
    const summary: Record<string, number> = {};
    const subjectUser = req.subjectUserId
      ? await this.getOwnedSubjectUser(tenantId, req.subjectUserId, email)
      : null;

    await this.updateRequest(tenantId, id, { status: 'processing' });

    // 物理删除联系人 + 同意
    summary.emailContacts = (await this.prisma.emailContact.deleteMany({ where: { tenantId, email } })).count;
    summary.consentRecords = (await this.prisma.consentRecord.deleteMany({ where: { tenantId, email } })).count;

    if (subjectUser) {
      summary.memories = (await this.prisma.userMemory.deleteMany({ where: { tenantId, userId: subjectUser.id } })).count;
      // 用户软匿名化（不删行，避免 FK 雪崩 + 保留账务）
      const anonEmail = `deleted-${subjectUser.id}@anonymized.local`;
      const anonymized = await this.prisma.user.updateMany({
        where: { id: subjectUser.id, tenantId, email },
        data: { email: anonEmail, displayName: 'Deleted User', phone: null, avatarUrl: null, status: 'disabled' },
      });
      if (anonymized.count !== 1) throw new NotFoundException('DSAR subject not found');
      summary.userAnonymized = anonymized.count;
    }

    // 匿名化 amazon 订单买家信息
    summary.ordersAnonymized = (await this.prisma.amazonOrder.updateMany({
      where: { account: { tenantId }, buyerEmail: email },
      data: { buyerEmail: null, buyerName: null, shippingAddress: Prisma.DbNull },
    })).count;

    await this.updateRequest(tenantId, id, { status: 'completed', completedAt: new Date(), affectedSummary: summary as any });
    return { summary };
  }

  async reject(tenantId: string, id: string, reason: string) {
    await this.get(tenantId, id);
    await this.updateRequest(tenantId, id, { status: 'rejected', reason });
    return this.get(tenantId, id);
  }

  /** 超期未完成的 DSAR —— cron / dashboard 用 */
  async overdue(tenantId?: string) {
    return this.prisma.complianceDsarRequest.findMany({
      where: {
        ...(tenantId ? { tenantId } : {}),
        status: { notIn: ['completed', 'rejected'] },
        dueAt: { lt: new Date() },
      },
      orderBy: { dueAt: 'asc' },
    });
  }

  private async getOwnedSubjectUser(tenantId: string, userId: string, email: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId, email },
      select: { id: true, email: true, displayName: true, locale: true, timezone: true, createdAt: true, lastLoginAt: true },
    });
    if (!user) throw new NotFoundException('DSAR subject not found');
    return user;
  }

  private async updateRequest(tenantId: string, id: string, data: Record<string, unknown>): Promise<void> {
    const result = await this.prisma.complianceDsarRequest.updateMany({ where: { id, tenantId }, data });
    if (result.count !== 1) throw new NotFoundException('DSAR request not found');
  }
}
