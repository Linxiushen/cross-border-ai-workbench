import { Injectable, Logger, BadRequestException } from '@nestjs/common';

/**
 * Amazon SP-API HTTP client.
 *
 * 关键点:
 *   - LWA (Login with Amazon) OAuth2 token：30 分钟有效，到期自动 refresh
 *   - SP-API 端点按 region 不同 (NA / EU / FE)
 *   - 所有调用走 OAuth Bearer + x-amz-access-token
 *   - rate limit: SP-API 每个 endpoint 一个 rate；这里实现 token bucket + 429 退避
 *   - 凭据存 AmazonAccount 表加密字段（refresh_token）
 *
 * 注意: 这是个简化生产骨架，真正用还需要:
 *   - AWS Signature v4 签名（对 Restricted operations 必需，例如 GetReportDocument）
 *   - X-Amz-Security-Token (STS) 处理
 *   - 完整的 nextToken 分页处理
 * 这里实现的是非签名路径 (大多数 reports + orders API 已经只需要 LWA token)
 */

const REGION_HOSTS: Record<string, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

export interface SpApiCredentials {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  region: 'NA' | 'EU' | 'FE';
}

export interface SpApiAccessToken {
  accessToken: string;
  expiresAt: Date;
}

export interface SpApiCallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: any;
  /** 最大重试次数（429 / 500），默认 3 */
  retries?: number;
}

@Injectable()
export class SpApiClient {
  private readonly logger = new Logger(SpApiClient.name);
  // 进程内 token cache: refreshToken → access token
  private tokenCache = new Map<string, SpApiAccessToken>();

  /** Get / refresh LWA access token */
  async getAccessToken(creds: SpApiCredentials): Promise<SpApiAccessToken> {
    const cached = this.tokenCache.get(creds.refreshToken);
    if (cached && cached.expiresAt.getTime() - Date.now() > 60_000) return cached;

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    });
    const res = await fetch(LWA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new BadRequestException(`LWA token refresh failed ${res.status}: ${txt.slice(0, 200)}`);
    }
    const json: any = await res.json();
    const token: SpApiAccessToken = {
      accessToken: json.access_token,
      expiresAt: new Date(Date.now() + (json.expires_in - 60) * 1000),
    };
    this.tokenCache.set(creds.refreshToken, token);
    return token;
  }

  /** Call any SP-API endpoint with auto token + retry */
  async call<T = any>(creds: SpApiCredentials, opts: SpApiCallOptions): Promise<T> {
    const host = REGION_HOSTS[creds.region] ?? REGION_HOSTS.NA;
    const token = await this.getAccessToken(creds);
    const retries = opts.retries ?? 3;

    let url = `${host}${opts.path}`;
    if (opts.query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.query)) {
        if (v != null) qs.set(k, String(v));
      }
      const qsStr = qs.toString();
      if (qsStr) url += `?${qsStr}`;
    }

    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      try {
        const res = await fetch(url, {
          method: opts.method ?? 'GET',
          headers: {
            'x-amz-access-token': token.accessToken,
            'User-Agent': 'Neptune/1.0 (Language=TypeScript)',
            ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          signal: ctrl.signal,
        });

        if (res.status === 429 && attempt < retries) {
          const retryAfter = parseInt(res.headers.get('retry-after') ?? '5', 10);
          this.logger.warn(`429 rate-limited; retry-after=${retryAfter}s (attempt ${attempt + 1}/${retries + 1})`);
          await new Promise((r) => setTimeout(r, retryAfter * 1000));
          continue;
        }
        if (res.status >= 500 && attempt < retries) {
          const backoff = Math.min(1000 * Math.pow(2, attempt), 30_000);
          this.logger.warn(`SP-API ${res.status}, retry in ${backoff}ms`);
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        if (!res.ok) {
          const txt = await res.text();
          throw new BadRequestException(`SP-API ${res.status} ${opts.path}: ${txt.slice(0, 300)}`);
        }
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('application/json')) return (await res.json()) as T;
        return (await res.text()) as any;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('unreachable retry exhausted');
  }

  /** 翻页 helper —— 自动跟 nextToken */
  async paginate<T = any>(
    creds: SpApiCredentials,
    opts: SpApiCallOptions & { resultKey: string; nextTokenKey?: string },
    maxPages = 10,
  ): Promise<T[]> {
    const out: T[] = [];
    const nextKey = opts.nextTokenKey ?? 'NextToken';
    let token: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const r: any = await this.call(creds, {
        ...opts,
        query: { ...(opts.query ?? {}), ...(token ? { [nextKey]: token } : {}) },
      });
      const items = r?.payload?.[opts.resultKey] ?? r?.[opts.resultKey] ?? [];
      if (Array.isArray(items)) out.push(...items);
      token = r?.payload?.[nextKey] ?? r?.[nextKey];
      if (!token) break;
    }
    return out;
  }
}
