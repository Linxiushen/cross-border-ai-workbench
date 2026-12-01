import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * 联系人管理 —— 导入 / 单条增删 / 从 Amazon 订单同步买家.
 */
@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(private readonly prisma: PrismaService) {}

  async upsert(input: {
    tenantId: string;
    email: string;
    firstName?: string;
    lastName?: string;
    tags?: string[];
    attributes?: any;
    source?: string;
  }) {
    return this.prisma.emailContact.upsert({
      where: { tenantId_email: { tenantId: input.tenantId, email: input.email.toLowerCase() } as any },
      create: {
        tenantId: input.tenantId,
        email: input.email.toLowerCase(),
        firstName: input.firstName,
        lastName: input.lastName,
        tags: input.tags ?? [],
        attributes: input.attributes ?? {},
        source: input.source ?? 'manual',
      },
      update: {
        firstName: input.firstName,
        lastName: input.lastName,
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.attributes ? { attributes: input.attributes } : {}),
      },
    });
  }

  /** 批量导入 —— CSV 解析后调用；去重 + 统计 */
  async bulkImport(tenantId: string, rows: Array<{ email: string; firstName?: string; lastName?: string; tags?: string[]; attributes?: any }>): Promise<{ imported: number; skipped: number }> {
    let imported = 0;
    let skipped = 0;
    for (const r of rows) {
      if (!r.email || !r.email.includes('@')) { skipped++; continue; }
      try {
        await this.upsert({ ...r, tenantId, source: 'import' });
        imported++;
      } catch {
        skipped++;
      }
    }
    return { imported, skipped };
  }

  /**
   * 从 Amazon 订单同步买家邮箱进联系人库（标 tag = 'amazon_buyer'）.
   * 注意: Amazon 现在给的是匿名转发邮箱；真生产需要 buyer-seller messaging API。
   */
  async syncFromAmazonOrders(tenantId: string, accountId: string): Promise<{ synced: number }> {
    const orders = await this.prisma.amazonOrder.findMany({
      where: { account: { tenantId, id: accountId }, buyerEmail: { not: null } },
      select: { buyerEmail: true, buyerName: true, amountCents: true, purchaseDate: true },
      take: 5000,
    });
    let synced = 0;
    for (const o of orders) {
      if (!o.buyerEmail) continue;
      try {
        await this.upsert({
          tenantId,
          email: o.buyerEmail,
          firstName: o.buyerName?.split(' ')[0],
          tags: ['amazon_buyer'],
          attributes: { last_order_date: o.purchaseDate.toISOString(), last_order_cents: o.amountCents },
          source: 'amazon_order',
        });
        synced++;
      } catch { /* skip dup */ }
    }
    return { synced };
  }

  list(tenantId: string, opts: { limit?: number; tag?: string; search?: string } = {}) {
    return this.prisma.emailContact.findMany({
      where: {
        tenantId,
        ...(opts.tag ? { tags: { has: opts.tag } } : {}),
        ...(opts.search ? { email: { contains: opts.search, mode: 'insensitive' } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(opts.limit ?? 100, 1000),
    });
  }

  async stats(tenantId: string) {
    const [total, subscribed, bounced] = await Promise.all([
      this.prisma.emailContact.count({ where: { tenantId } }),
      this.prisma.emailContact.count({ where: { tenantId, subscribed: true, bounced: false } }),
      this.prisma.emailContact.count({ where: { tenantId, bounced: true } }),
    ]);
    return { total, subscribed, bounced, unsubscribed: total - subscribed - bounced };
  }
}
