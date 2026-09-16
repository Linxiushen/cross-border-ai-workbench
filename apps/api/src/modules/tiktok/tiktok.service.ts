import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { TikTokClient } from './tiktok-client';
import { TikTokRegion, TIKTOK_PATHS, TIKTOK_REGIONS } from './tiktok.types';

@Injectable()
export class TikTokService {
  private readonly logger = new Logger(TikTokService.name);

  constructor(private readonly prisma: PrismaService) {}

  getAuthorizeUrl(tenantId: string, region: TikTokRegion): string {
    const appKey = process.env.TIKTOK_APP_KEY;
    if (!appKey) throw new BadRequestException('TIKTOK_APP_KEY not set');
    const state = Buffer.from(JSON.stringify({ tenantId, region })).toString('base64url');
    return `${TIKTOK_PATHS.authorize}?app_key=${appKey}&state=${state}`;
  }

  async handleOAuthCallback(opts: { state: string; code: string }) {
    let decoded: any;
    try {
      decoded = JSON.parse(Buffer.from(opts.state, 'base64url').toString());
    } catch {
      throw new BadRequestException('OAuth state 无效或已过期，请回到「设置 → 集成」重新发起 TikTok 授权。');
    }
    const tenantId: string = decoded?.tenantId;
    const region: TikTokRegion = decoded?.region;
    if (!tenantId || !region) {
      throw new BadRequestException('OAuth state 缺少必要信息，请重新发起 TikTok 授权。');
    }

    const appKey = process.env.TIKTOK_APP_KEY;
    const appSecret = process.env.TIKTOK_APP_SECRET;
    if (!appKey || !appSecret) throw new BadRequestException('TikTok app credentials not set');

    // 换 access_token
    const regionCfg = TIKTOK_REGIONS[region];
    const url = `${regionCfg.endpoint}${TIKTOK_PATHS.token}?app_key=${appKey}&app_secret=${appSecret}&auth_code=${opts.code}&grant_type=authorized_code`;
    const res = await fetch(url);
    if (!res.ok) throw new BadRequestException(`Token exchange failed: ${await res.text()}`);
    const json = (await res.json()) as any;
    const data = json.data ?? {};
    const accessToken: string = data.access_token;
    const refreshToken: string = data.refresh_token;
    const shopCipher: string = data.shop_cipher ?? data.open_id;

    if (!accessToken) throw new BadRequestException('No access_token in response');

    const credentialsBlob = JSON.stringify({ accessToken, refreshToken, shopCipher });
    return this.prisma.sellerAccount.upsert({
      where: { id: shopCipher },
      create: {
        tenantId,
        platform: 'tiktok',
        marketplaceId: region,
        accountName: data.seller_name ?? shopCipher,
        credentialsEncrypted: Buffer.from(credentialsBlob),
        status: 'active',
      },
      update: {
        credentialsEncrypted: Buffer.from(credentialsBlob),
        status: 'active',
        lastSyncAt: new Date(),
      },
    });
  }

  async listProducts(tenantId: string, region: TikTokRegion = 'US') {
    const client = await this.makeClient(tenantId, region);
    if (!client) return this.mockProducts();
    return client.searchProducts({ page_size: 20 });
  }

  async listOrders(tenantId: string, since: Date, region: TikTokRegion = 'US') {
    const client = await this.makeClient(tenantId, region);
    if (!client) return this.mockOrders();
    return client.searchOrders({
      create_time_ge: Math.floor(since.getTime() / 1000),
      page_size: 50,
    });
  }

  async listAuthorizedShops(tenantId: string, region: TikTokRegion = 'US') {
    const client = await this.makeClient(tenantId, region);
    if (!client) return { mock: true, shops: [] };
    return client.getAuthorizedShops();
  }

  private async makeClient(tenantId: string, region: TikTokRegion): Promise<TikTokClient | null> {
    const appKey = process.env.TIKTOK_APP_KEY;
    const appSecret = process.env.TIKTOK_APP_SECRET;
    if (!appKey || !appSecret) return null;

    const acc = await this.prisma.sellerAccount.findFirst({
      where: { tenantId, platform: 'tiktok', marketplaceId: region, status: 'active' },
    });
    if (!acc || !acc.credentialsEncrypted) return null;

    const creds = JSON.parse(Buffer.from(acc.credentialsEncrypted).toString());
    return new TikTokClient({
      appKey,
      appSecret,
      accessToken: creds.accessToken,
      shopCipher: creds.shopCipher,
      region,
    });
  }

  private mockProducts() {
    return {
      mock: true,
      products: Array.from({ length: 5 }).map((_, i) => ({
        product_id: `mock_${i + 1}`,
        title: `TikTok 爆款 #${i + 1}`,
        price: { sale_price_amount: (15 + i * 8).toFixed(2), currency: 'USD' },
        sku_count: 2 + i,
        status: 'ACTIVATE',
        views_7d: Math.floor(1000 + Math.random() * 50_000),
        gmv_usd_7d: Math.floor(200 + Math.random() * 8000),
      })),
    };
  }

  private mockOrders() {
    return {
      mock: true,
      orders: Array.from({ length: 3 }).map((_, i) => ({
        order_id: `MOCK_TT_${Date.now()}_${i}`,
        status: ['DELIVERED', 'IN_TRANSIT', 'AWAITING_SHIPMENT'][i],
        total_amount: { value: '29.99', currency: 'USD' },
        creator_handle: `@creator_${i + 1}`,
      })),
    };
  }
}
