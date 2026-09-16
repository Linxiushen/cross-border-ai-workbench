import { Logger } from '@nestjs/common';
import { MarketplaceCode, MARKETPLACE_IDS, regionFor } from './spapi.types';

/**
 * Amazon SP-API client wrapper.
 *
 * 流程:
 * 1) 通过 LWA (Login with Amazon) refresh_token 换 access_token (1h 有效)
 * 2) access_token 放到 x-amz-access-token header
 * 3) （生产建议）AWS SigV4 签名（可选 - 2023+ 已可省）
 *
 * 简化实现 (此版本):
 *  - 直接走 grantless / LWA-only 请求 (适用于 Catalog Items API 等 grantless 接口)
 *  - 完整签名版需要加 AWS4-HMAC-SHA256（生产前补）
 */
export class SPAPIClient {
  private readonly logger = new Logger(SPAPIClient.name);
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    private readonly opts: {
      refreshToken: string;
      clientId: string;
      clientSecret: string;
      marketplace: MarketplaceCode;
    },
  ) {}

  private async ensureToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) return this.accessToken;

    const res = await fetch('https://api.amazon.com/auth/o2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.opts.refreshToken,
        client_id: this.opts.clientId,
        client_secret: this.opts.clientSecret,
      }),
    });
    if (!res.ok) throw new Error(`LWA token exchange failed: ${await res.text()}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.accessToken = json.access_token;
    this.tokenExpiresAt = Date.now() + json.expires_in * 1000;
    return this.accessToken;
  }

  private async call(path: string, init: RequestInit = {}): Promise<any> {
    const token = await this.ensureToken();
    const region = regionFor(this.opts.marketplace);
    const url = `${region.endpoint}${path}`;

    const res = await fetch(url, {
      ...init,
      headers: {
        'x-amz-access-token': token,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
    if (!res.ok) throw new Error(`SP-API ${res.status}: ${await res.text()}`);
    return res.json();
  }

  // ─────────── Catalog: 按 ASIN 拿商品详情 ───────────
  async getCatalogItem(asin: string) {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call(
      `/catalog/2022-04-01/items/${asin}?marketplaceIds=${mp}&includedData=attributes,images,salesRanks,summaries`,
    );
  }

  // ─────────── Listings: 拿自己的 listing ───────────
  async getMyListing(sellerId: string, sku: string) {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call(
      `/listings/2021-08-01/items/${sellerId}/${encodeURIComponent(sku)}?marketplaceIds=${mp}`,
    );
  }

  // ─────────── Listings: 创建/更新 ───────────
  async putListing(sellerId: string, sku: string, productType: string, attributes: Record<string, any>) {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call(
      `/listings/2021-08-01/items/${sellerId}/${encodeURIComponent(sku)}?marketplaceIds=${mp}`,
      {
        method: 'PUT',
        body: JSON.stringify({ productType, attributes }),
      },
    );
  }

  // ─────────── Orders: 列出最近订单 ───────────
  async listOrders(createdAfterIso: string) {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call(`/orders/v0/orders?MarketplaceIds=${mp}&CreatedAfter=${createdAfterIso}`);
  }

  // ─────────── Inventory ───────────
  async getInventorySummary() {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call(`/fba/inventory/v1/summaries?details=true&granularityType=Marketplace&granularityId=${mp}&marketplaceIds=${mp}`);
  }

  // ─────────── Reports: 触发一个报表 ───────────
  async requestReport(reportType: string, dataStartTime: string, dataEndTime: string) {
    const mp = MARKETPLACE_IDS[this.opts.marketplace];
    return this.call('/reports/2021-06-30/reports', {
      method: 'POST',
      body: JSON.stringify({
        reportType,
        marketplaceIds: [mp],
        dataStartTime,
        dataEndTime,
      }),
    });
  }
}
