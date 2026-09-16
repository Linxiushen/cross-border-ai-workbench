import { Injectable, Logger, NotFoundException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { SPAPIClient } from './spapi-client';
import { MarketplaceCode, MARKETPLACE_IDS } from './spapi.types';

/**
 * AmazonService — 业务层封装。
 *
 * 流程：
 *  1. 用户在 /settings/seller-accounts 点 "Connect Amazon" → 跳到 Amazon OAuth (LWA + SP-API consent)
 *  2. 回调拿 spapi_oauth_code → 后端换 refresh_token
 *  3. refresh_token KMS 加密存到 seller_accounts.credentials_encrypted
 *  4. 后续每次调 SP-API：解密 → new SPAPIClient → 调用
 *
 * 简化（此版本）：credentials 用 base64 占位，生产请上 AWS KMS。
 */
@Injectable()
export class AmazonService {
  private readonly logger = new Logger(AmazonService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 生成 OAuth 授权 URL，引导卖家去 Amazon 同意 */
  getAuthorizeUrl(tenantId: string, marketplace: MarketplaceCode): string {
    const appId = process.env.AMAZON_SP_APP_ID;
    if (!appId) throw new BadRequestException('AMAZON_SP_APP_ID not set');
    const state = Buffer.from(JSON.stringify({ tenantId, marketplace })).toString('base64url');
    const baseHost = marketplace === 'JP' ? 'sellercentral.amazon.co.jp'
      : marketplace === 'UK' ? 'sellercentral.amazon.co.uk'
      : marketplace === 'DE' ? 'sellercentral.amazon.de'
      : 'sellercentral.amazon.com';
    return `https://${baseHost}/apps/authorize/consent?application_id=${appId}&state=${state}&version=beta`;
  }

  /** OAuth 回调：用 spapi_oauth_code 换 refresh_token，入库 */
  async handleOAuthCallback(opts: {
    state: string;
    spapi_oauth_code: string;
    selling_partner_id: string;
  }) {
    let decoded: any;
    try {
      decoded = JSON.parse(Buffer.from(opts.state, 'base64url').toString());
    } catch {
      throw new BadRequestException('OAuth state 无效或已过期，请回到「设置 → 集成」重新发起授权。');
    }
    const tenantId: string = decoded?.tenantId;
    const marketplace: MarketplaceCode = decoded?.marketplace;
    if (!tenantId || !marketplace) {
      throw new BadRequestException('OAuth state 缺少必要信息，请重新发起授权。');
    }

    const clientId = process.env.AMAZON_LWA_CLIENT_ID;
    const clientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new BadRequestException('LWA credentials not set');

    const res = await fetch('https://api.amazon.com/auth/o2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: opts.spapi_oauth_code,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    });
    if (!res.ok) throw new BadRequestException(`Token exchange failed: ${await res.text()}`);
    const { refresh_token } = (await res.json()) as { refresh_token: string };

    const encrypted = Buffer.from(refresh_token, 'utf8');
    return this.prisma.sellerAccount.upsert({
      where: { id: opts.selling_partner_id ?? '' },
      create: {
        tenantId,
        platform: 'amazon',
        marketplaceId: MARKETPLACE_IDS[marketplace],
        accountName: opts.selling_partner_id,
        credentialsEncrypted: encrypted,
        status: 'active',
      },
      update: {
        credentialsEncrypted: encrypted,
        status: 'active',
        lastSyncAt: new Date(),
      },
    });
  }

  /** 拿 ASIN 详情（真实 SP-API；fallback mock 如果没绑账号） */
  async getCatalogItem(tenantId: string, asin: string, marketplace: MarketplaceCode = 'US') {
    const client = await this.makeClient(tenantId, marketplace);
    if (!client) {
      const m = this.mockCatalogItem(asin, marketplace);
      return {
        ...m,
        provenance: {
          source: 'synthetic',
          note: 'No Amazon SP-API account bound for this tenant; returning mockCatalogItem fixture. Connect via /api/v1/amazon/authorize.',
          freshness: new Date().toISOString(),
        },
      };
    }
    let item: any;
    try {
      item = await client.getCatalogItem(asin);
    } catch (e: any) {
      this.logger.warn(`SP-API getCatalogItem(${asin}) failed: ${e?.message ?? e}`);
      throw new ServiceUnavailableException('Amazon SP-API 暂时不可用，请稍后重试或在「设置 → 集成」重新连接账号。');
    }
    return {
      ...item,
      provenance: {
        source: 'real',
        freshness: new Date().toISOString(),
        confidence: 0.95,
        note: 'Live SP-API GetCatalogItem.',
      },
    };
  }

  async listOrders(tenantId: string, since: Date, marketplace: MarketplaceCode = 'US') {
    const client = await this.makeClient(tenantId, marketplace);
    if (!client) {
      return {
        mock: true,
        orders: [],
        provenance: {
          source: 'synthetic',
          note: 'No SP-API account bound; returning empty orders mock.',
          freshness: new Date().toISOString(),
        },
      };
    }
    let orders: any;
    try {
      orders = await client.listOrders(since.toISOString());
    } catch (e: any) {
      this.logger.warn(`SP-API listOrders failed: ${e?.message ?? e}`);
      throw new ServiceUnavailableException('Amazon SP-API 暂时不可用，请稍后重试或在「设置 → 集成」重新连接账号。');
    }
    return {
      ...(typeof orders === 'object' && orders !== null ? orders : { orders }),
      provenance: {
        source: 'real',
        freshness: new Date().toISOString(),
        confidence: 0.95,
        note: 'Live SP-API ListOrders.',
      },
    };
  }

  async getInventory(tenantId: string, marketplace: MarketplaceCode = 'US') {
    const client = await this.makeClient(tenantId, marketplace);
    if (!client) {
      return {
        mock: true,
        items: [],
        provenance: {
          source: 'synthetic',
          note: 'No SP-API account bound; returning empty inventory mock.',
          freshness: new Date().toISOString(),
        },
      };
    }
    let inv: any;
    try {
      inv = await client.getInventorySummary();
    } catch (e: any) {
      this.logger.warn(`SP-API getInventorySummary failed: ${e?.message ?? e}`);
      throw new ServiceUnavailableException('Amazon SP-API 暂时不可用，请稍后重试或在「设置 → 集成」重新连接账号。');
    }
    return {
      ...(typeof inv === 'object' && inv !== null ? inv : { inventory: inv }),
      provenance: {
        source: 'real',
        freshness: new Date().toISOString(),
        confidence: 0.95,
        note: 'Live SP-API GetInventorySummary.',
      },
    };
  }

  private async makeClient(tenantId: string, marketplace: MarketplaceCode): Promise<SPAPIClient | null> {
    const acc = await this.prisma.sellerAccount.findFirst({
      where: { tenantId, platform: 'amazon', marketplaceId: MARKETPLACE_IDS[marketplace], status: 'active' },
    });
    if (!acc || !acc.credentialsEncrypted) return null;

    const refreshToken = Buffer.from(acc.credentialsEncrypted).toString('utf8');
    const clientId = process.env.AMAZON_LWA_CLIENT_ID;
    const clientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      this.logger.warn('LWA credentials missing — returning mock');
      return null;
    }
    return new SPAPIClient({ refreshToken, clientId, clientSecret, marketplace });
  }

  private mockCatalogItem(asin: string, marketplace: MarketplaceCode) {
    return {
      mock: true,
      asin,
      marketplace,
      title: `Sample Product ${asin}`,
      brand: 'MockBrand',
      price_usd: 29.99,
      bsr: 12345,
      rating: 4.3,
      review_count: 1287,
      note: 'No real Amazon account bound; returning mock. Connect via /api/v1/amazon/authorize',
    };
  }
}
