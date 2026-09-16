import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { SpApiClient } from './sp-api-client.service';

const INVENTORY_API_PATH = '/fba/inventory/v1/summaries';

@Injectable()
export class AmazonInventorySyncService {
  private readonly logger = new Logger(AmazonInventorySyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: SpApiClient,
  ) {}

  /**
   * 拉 FBA Inventory Summaries —— 每个 SKU 的可售 / 入库中 / 不可售数量.
   */
  async syncInventoryForAccount(tenantId: string, accountId: string): Promise<{ ingested: number; updated: number; errors: number }> {
    const account = await this.prisma.amazonAccount.findFirst({ where: { id: accountId, tenantId } });
    if (!account) throw new NotFoundException('Amazon 账号未找到或未连接（请先在「设置 → 集成」绑定账号）');

    const creds = {
      refreshToken: account.refreshToken,
      clientId: account.lwaClientId ?? '',
      clientSecret: process.env.LWA_CLIENT_SECRET ?? '',
      region: account.region as 'NA' | 'EU' | 'FE',
    };

    let ingested = 0;
    let updated = 0;
    let errors = 0;
    try {
      const items: any[] = await this.client.paginate(creds, {
        method: 'GET',
        path: INVENTORY_API_PATH,
        query: {
          granularityType: 'Marketplace',
          granularityId: account.marketplaceId,
          marketplaceIds: account.marketplaceId,
          details: true,
        },
        resultKey: 'inventorySummaries',
        nextTokenKey: 'nextToken',
      }, 20);

      for (const item of items) {
        try {
          const sku = item.sellerSku ?? '';
          if (!sku) continue;
          const detail = item.inventoryDetails ?? {};
          const data = {
            accountId,
            sku,
            asin: item.asin ?? null,
            fnsku: item.fnSku ?? null,
            productName: item.productName ?? null,
            conditionType: item.condition ?? null,
            totalQuantity: item.totalQuantity ?? 0,
            fulfillableQuantity: detail.fulfillableQuantity ?? 0,
            inboundQuantity: (detail.inboundReceivingQuantity ?? 0) + (detail.inboundShippedQuantity ?? 0) + (detail.inboundWorkingQuantity ?? 0),
            reservedQuantity: detail.reservedQuantity?.totalReservedQuantity ?? 0,
            unsellableQuantity: detail.unfulfillableQuantity?.totalUnfulfillableQuantity ?? 0,
            marketplaceId: account.marketplaceId,
            lastUpdatedAt: item.lastUpdatedTime ? new Date(item.lastUpdatedTime) : new Date(),
            rawJson: item as any,
          };
          const existing = await this.prisma.amazonInventoryItem.findUnique({
            where: { accountId_sku_marketplaceId: { accountId, sku, marketplaceId: account.marketplaceId } as any },
          });
          if (existing) {
            await this.prisma.amazonInventoryItem.update({ where: { id: existing.id }, data });
            updated++;
          } else {
            await this.prisma.amazonInventoryItem.create({ data });
            ingested++;
          }
        } catch (e: any) {
          this.logger.warn(`inventory item failed: ${e.message}`);
          errors++;
        }
      }
      return { ingested, updated, errors };
    } catch (e: any) {
      this.logger.error(`inventory sync failed: ${e.message}`);
      throw e;
    }
  }

  /** 缺货风险报告 —— 拉所有 SKU 配近 30 天销量算 days-of-stock */
  async stockRiskReport(accountId: string): Promise<Array<{
    sku: string;
    asin: string | null;
    productName: string | null;
    fulfillableQuantity: number;
    avgDailySales: number;
    daysOfStock: number | null;
    risk: 'critical' | 'high' | 'medium' | 'low' | 'overstocked';
  }>> {
    const items = await this.prisma.amazonInventoryItem.findMany({ where: { accountId } });
    const since = new Date(Date.now() - 30 * 86400_000);
    const skus = items.map((i) => i.sku);
    // 一次性查所有 SKU 的近 30 天销量
    const salesRows = await this.prisma.$queryRaw<Array<{ sku: string; qty: bigint }>>`
      SELECT i.sku, COALESCE(SUM(i.quantity), 0)::bigint AS qty
      FROM amazon_order_items i
      JOIN amazon_orders o ON o.id = i.order_id
      WHERE o.account_id = ${accountId}::uuid
        AND o.purchase_date >= ${since}
        AND i.sku = ANY(${skus}::text[])
      GROUP BY i.sku
    `.catch(() => []);
    const salesMap = new Map<string, number>();
    for (const r of salesRows) salesMap.set(r.sku, Number(r.qty));

    return items.map((i) => {
      const sales30d = salesMap.get(i.sku) ?? 0;
      const avg = sales30d / 30;
      const dos = avg > 0 ? Math.floor(i.fulfillableQuantity / avg) : null;
      let risk: 'critical' | 'high' | 'medium' | 'low' | 'overstocked';
      if (dos == null) risk = 'low';
      else if (dos < 14) risk = 'critical';
      else if (dos < 35) risk = 'high';
      else if (dos < 60) risk = 'medium';
      else if (dos < 180) risk = 'low';
      else risk = 'overstocked';
      return {
        sku: i.sku,
        asin: i.asin,
        productName: i.productName,
        fulfillableQuantity: i.fulfillableQuantity,
        avgDailySales: +avg.toFixed(2),
        daysOfStock: dos,
        risk,
      };
    });
  }
}
