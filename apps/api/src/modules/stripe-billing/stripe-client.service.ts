import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Thin Stripe REST client（不引 stripe SDK，纯 fetch + form-encoding）.
 *
 * 为什么不用官方 SDK:
 *   - 官方 SDK ~5MB + 一堆 transitive deps
 *   - 我们只用 customers / subscriptions / invoices / checkout / webhook 验签 5 个面
 *   - fetch + x-www-form-urlencoded 足够，且能精确控制重试 / 幂等
 *
 * Stripe API 约定:
 *   - 所有写操作支持 Idempotency-Key header（防重复扣款）
 *   - 嵌套参数用 bracket 语法: items[0][price]=price_xxx
 *   - 认证: Authorization: Bearer sk_xxx
 *   - webhook 验签: HMAC-SHA256 over "t=<ts>.<raw_body>"，对比 Stripe-Signature header
 */
@Injectable()
export class StripeClient {
  private readonly logger = new Logger(StripeClient.name);
  private readonly apiBase = 'https://api.stripe.com/v1';

  private get secretKey(): string {
    return process.env.STRIPE_SECRET_KEY ?? '';
  }
  get webhookSecret(): string {
    return process.env.STRIPE_WEBHOOK_SECRET ?? '';
  }
  get enabled(): boolean {
    return !!this.secretKey;
  }

  /** 通用调用 —— path 形如 'customers' / 'subscriptions/sub_xxx' */
  async call<T = any>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    params?: Record<string, any>,
    idempotencyKey?: string,
  ): Promise<T> {
    if (!this.enabled) throw new BadRequestException('STRIPE_SECRET_KEY not configured');
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let url = `${this.apiBase}/${path}`;
    let body: string | undefined;
    if (method === 'GET' && params) {
      const qs = encodeForm(params);
      if (qs) url += `?${qs}`;
    } else if (params) {
      body = encodeForm(params);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetch(url, { method, headers, body, signal: ctrl.signal });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error?.message ?? `Stripe ${res.status}`;
        throw new BadRequestException(`Stripe error: ${msg}`);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }

  // ─── 高层 helpers ───

  createCustomer(input: { email?: string; name?: string; metadata?: Record<string, string> }, idem?: string) {
    return this.call('POST', 'customers', {
      ...(input.email ? { email: input.email } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.metadata ? flattenMeta('metadata', input.metadata) : {}),
    }, idem);
  }

  createCheckoutSession(input: {
    customerId: string;
    priceId: string;
    quantity?: number;
    mode?: 'subscription' | 'payment';
    successUrl: string;
    cancelUrl: string;
    trialDays?: number;
  }) {
    return this.call('POST', 'checkout/sessions', {
      customer: input.customerId,
      mode: input.mode ?? 'subscription',
      'line_items[0][price]': input.priceId,
      'line_items[0][quantity]': input.quantity ?? 1,
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      ...(input.trialDays ? { 'subscription_data[trial_period_days]': input.trialDays } : {}),
    });
  }

  getSubscription(subId: string) {
    return this.call('GET', `subscriptions/${subId}`);
  }

  /** 升级 / 降级: 改 subscription item 的 price，按比例 proration */
  updateSubscriptionPrice(subId: string, itemId: string, newPriceId: string, quantity = 1) {
    return this.call('POST', `subscriptions/${subId}`, {
      'items[0][id]': itemId,
      'items[0][price]': newPriceId,
      'items[0][quantity]': quantity,
      proration_behavior: 'create_prorations',
    });
  }

  cancelSubscription(subId: string, atPeriodEnd = true) {
    if (atPeriodEnd) {
      return this.call('POST', `subscriptions/${subId}`, { cancel_at_period_end: 'true' });
    }
    return this.call('DELETE', `subscriptions/${subId}`);
  }

  createBillingPortalSession(customerId: string, returnUrl: string) {
    return this.call('POST', 'billing_portal/sessions', { customer: customerId, return_url: returnUrl });
  }

  listInvoices(customerId: string, limit = 20) {
    return this.call('GET', 'invoices', { customer: customerId, limit });
  }

  /**
   * Webhook 验签 —— 防伪造事件。
   * Stripe-Signature: t=<ts>,v1=<sig>[,v1=<sig2>]
   * 计算 HMAC-SHA256(secret, "<t>.<rawBody>")，比对任一 v1。
   */
  verifyWebhook(rawBody: string, signatureHeader: string, toleranceSec = 300): boolean {
    if (!this.webhookSecret) {
      this.logger.warn('STRIPE_WEBHOOK_SECRET not set — skipping signature verification (DEV ONLY)');
      return true;
    }
    const parts = Object.fromEntries(
      signatureHeader.split(',').map((kv) => {
        const [k, v] = kv.split('=');
        return [k.trim(), v];
      }),
    );
    const ts = parts['t'];
    const v1 = parts['v1'];
    if (!ts || !v1) return false;

    // 时间窗防重放
    const tsNum = parseInt(ts, 10);
    if (Math.abs(Date.now() / 1000 - tsNum) > toleranceSec) {
      this.logger.warn('Stripe webhook timestamp outside tolerance');
      return false;
    }

    const expected = createHmac('sha256', this.webhookSecret)
      .update(`${ts}.${rawBody}`)
      .digest('hex');
    try {
      return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
    } catch {
      return false;
    }
  }
}

/** 把对象 flatten 成 x-www-form-urlencoded（支持已经是 bracket 形式的 key）*/
function encodeForm(params: Record<string, any>): string {
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return pairs.join('&');
}

function flattenMeta(prefix: string, meta: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) out[`${prefix}[${k}]`] = v;
  return out;
}
