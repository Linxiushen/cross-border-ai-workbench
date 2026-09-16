import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { SpApiClient } from './sp-api-client.service';

// Amazon Ads API 走单独 host —— 这里给个 stub 演示同步流程；生产用 advertising-api-na.amazon.com / etc
const ADS_API_BASE = 'https://advertising-api.amazon.com';

@Injectable()
export class AmazonAdsSyncService {
  private readonly logger = new Logger(AmazonAdsSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: SpApiClient,
  ) {}

  /**
   * Sync all Sponsored Products campaigns + 7-day reporting metrics.
   *
   * 真生产需要的 calls (按顺序):
   *   1. POST /v2/sp/campaigns/list -> campaign list
   *   2. POST /reporting/reports -> request campaigns report with metrics columns
   *   3. Poll GET /reporting/reports/{reportId} -> wait status=COMPLETED
   *   4. GET reportDocument signed url -> download .json.gz
   *   5. parse + merge to AmazonAdCampaign
   *
   * 这里用单次 mock 数据，生产用户自己接 Ads API token。
   */
  async syncCampaignsForAccount(tenantId: string, accountId: string): Promise<{
    campaigns: number;
    updated: number;
    provenance: {
      source: 'real' | 'synthetic';
      note: string;
      freshness: string;
    };
  }> {
    const account = await this.prisma.amazonAccount.findFirst({ where: { id: accountId, tenantId } });
    if (!account) throw new NotFoundException('Amazon 账号未找到或未连接（请先在「设置 → 集成」绑定账号）');

    // Mock campaign list (生产替换为 Ads API client). We expose provenance on
    // the return value so callers (profit-pulse rollup, ppc-autopilot) can
    // tell the LLM whether downstream metrics are real or seeded.
    const mockCampaigns = this.mockCampaigns(account.marketplaceId);

    let created = 0;
    let updated = 0;
    for (const c of mockCampaigns) {
      const existing = await this.prisma.amazonAdCampaign.findUnique({
        where: { accountId_amazonCampaignId: { accountId, amazonCampaignId: c.campaignId } as any },
      });
      const data = {
        accountId,
        amazonCampaignId: c.campaignId,
        name: c.name,
        campaignType: c.campaignType,
        targetingType: c.targetingType,
        state: c.state as any,
        dailyBudgetCents: Math.round(c.dailyBudget * 100),
        startDate: new Date(c.startDate),
        endDate: c.endDate ? new Date(c.endDate) : null,
        marketplaceId: account.marketplaceId,
        impressions7d: c.metrics.impressions,
        clicks7d: c.metrics.clicks,
        spendCents7d: Math.round(c.metrics.spend * 100),
        salesCents7d: Math.round(c.metrics.sales * 100),
        acos7d: c.metrics.spend > 0 ? (c.metrics.spend / c.metrics.sales) * 100 : null,
        ctr7d: c.metrics.impressions > 0 ? c.metrics.clicks / c.metrics.impressions : null,
      };
      if (existing) {
        await this.prisma.amazonAdCampaign.update({ where: { id: existing.id }, data });
        updated++;
      } else {
        await this.prisma.amazonAdCampaign.create({ data });
        created++;
      }
    }
    return {
      campaigns: created,
      updated,
      provenance: {
        source: 'synthetic',
        note:
          'Sync pulled from mockCampaigns() seeder (no real Amazon Advertising API token). ' +
          'AmazonAdCampaign rows are placeholder impressions/clicks/spend/sales — do not use as truth in optimization decisions.',
        freshness: new Date().toISOString(),
      },
    };
  }

  /** 给广告 panel 的统计 */
  async campaignSummary(accountId: string): Promise<{
    totalSpendCents: number;
    totalSalesCents: number;
    avgAcos: number | null;
    activeCount: number;
    pausedCount: number;
    topByAcos: Array<{ id: string; name: string; acos: number | null; spendCents: number }>;
  }> {
    const camps = await this.prisma.amazonAdCampaign.findMany({ where: { accountId } });
    let totalSpend = 0;
    let totalSales = 0;
    let active = 0;
    let paused = 0;
    for (const c of camps) {
      totalSpend += c.spendCents7d;
      totalSales += c.salesCents7d;
      if (c.state === 'enabled') active++;
      else if (c.state === 'paused') paused++;
    }
    const avgAcos = totalSales > 0 ? (totalSpend / totalSales) * 100 : null;
    const topByAcos = [...camps]
      .filter((c) => c.acos7d != null && c.spendCents7d > 0)
      .sort((a, b) => (b.acos7d ?? 0) - (a.acos7d ?? 0))
      .slice(0, 10)
      .map((c) => ({ id: c.id, name: c.name, acos: c.acos7d, spendCents: c.spendCents7d }));
    return { totalSpendCents: totalSpend, totalSalesCents: totalSales, avgAcos, activeCount: active, pausedCount: paused, topByAcos };
  }

  /**
   * 暂停一个 campaign —— 调 Ads API PUT campaigns
   * 生产: PUT /sp/campaigns 请求 body { campaignId, state: 'paused' }
   */
  async pauseCampaign(accountId: string, campaignId: string): Promise<{ ok: boolean }> {
    // Mock impl —— 实际生产调 Ads API
    await this.prisma.amazonAdCampaign.updateMany({
      where: { accountId, amazonCampaignId: campaignId },
      data: { state: 'paused' },
    });
    return { ok: true };
  }

  /** Mock campaign data 用于 dev 测试 —— 真生产移除 */
  private mockCampaigns(marketplaceId: string) {
    const seed = marketplaceId.charCodeAt(0);
    return Array.from({ length: 8 }).map((_, i) => ({
      campaignId: `mock-${marketplaceId}-${i}`,
      name: `Auto Campaign ${i + 1}`,
      campaignType: 'sponsoredProducts',
      targetingType: i % 2 === 0 ? 'auto' : 'manual',
      state: i < 6 ? 'enabled' : 'paused',
      dailyBudget: 50 + (seed + i * 7) % 100,
      startDate: new Date(Date.now() - (30 + i * 5) * 86400_000).toISOString(),
      endDate: null,
      metrics: {
        impressions: 1000 + (seed + i * 17) * 100,
        clicks: 20 + (seed + i * 3) % 80,
        spend: 80 + (seed + i * 11) % 200,
        sales: 200 + (seed + i * 23) % 500,
      },
    }));
  }
}
