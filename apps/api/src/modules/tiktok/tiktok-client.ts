import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { TIKTOK_REGIONS, TIKTOK_PATHS, TikTokRegion } from './tiktok.types';

/**
 * TikTok Shop API Client
 *
 * 签名规则（TikTok Shop Open Platform）：
 *  1. 把 query params 按 key 字典排序
 *  2. 拼接 app_secret + sorted_path + sorted_params + body + app_secret
 *  3. HMAC-SHA256(string, app_secret)
 *
 * 文档: https://partner.tiktokshop.com/docv2/page/64f199a98f47e702c81a40e0
 */
export class TikTokClient {
  private readonly logger = new Logger(TikTokClient.name);

  constructor(
    private readonly opts: {
      appKey: string;
      appSecret: string;
      accessToken: string;
      shopCipher: string;
      region: TikTokRegion;
    },
  ) {}

  private sign(path: string, params: Record<string, string>, body?: string): string {
    // 排序所有 query 参数（除 sign 和 access_token 外）
    const sortedKeys = Object.keys(params)
      .filter((k) => k !== 'sign' && k !== 'access_token')
      .sort();
    let str = this.opts.appSecret + path;
    for (const k of sortedKeys) str += k + params[k];
    if (body) str += body;
    str += this.opts.appSecret;
    return createHmac('sha256', this.opts.appSecret).update(str).digest('hex');
  }

  private async call<T = any>(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    queryParams: Record<string, string> = {},
    body?: any,
  ): Promise<T> {
    const region = TIKTOK_REGIONS[this.opts.region];
    const ts = Math.floor(Date.now() / 1000).toString();
    const params: Record<string, string> = {
      app_key: this.opts.appKey,
      timestamp: ts,
      shop_cipher: this.opts.shopCipher,
      ...queryParams,
    };
    const bodyStr = body ? JSON.stringify(body) : undefined;
    params.sign = this.sign(path, params, bodyStr);
    const url = `${region.endpoint}${path}?${new URLSearchParams(params).toString()}`;

    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-tts-access-token': this.opts.accessToken,
      },
      body: bodyStr,
    });
    if (!res.ok) throw new Error(`TikTok API ${res.status}: ${await res.text()}`);
    const json = (await res.json()) as { code: number; message: string; data: T };
    if (json.code !== 0) throw new Error(`TikTok API error: ${json.code} ${json.message}`);
    return json.data;
  }

  // ─── 列出 shop（验证授权） ───
  getAuthorizedShops() {
    return this.call(TIKTOK_PATHS.shop);
  }

  // ─── 搜索店内 products ───
  searchProducts(opts: { page_size?: number; status?: string } = {}) {
    return this.call(TIKTOK_PATHS.products, 'POST', { page_size: String(opts.page_size ?? 20) }, {
      status: opts.status ?? 'ACTIVATE',
    });
  }

  // ─── 搜索订单 ───
  searchOrders(opts: { create_time_ge?: number; page_size?: number } = {}) {
    return this.call(TIKTOK_PATHS.orders, 'POST', { page_size: String(opts.page_size ?? 20) }, {
      create_time_ge: opts.create_time_ge,
    });
  }
}
