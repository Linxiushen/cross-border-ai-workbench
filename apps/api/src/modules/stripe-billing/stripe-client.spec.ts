import { describe, it, expect, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { StripeClient } from './stripe-client.service';

describe('StripeClient.verifyWebhook', () => {
  let client: StripeClient;
  const secret = 'whsec_test_secret';

  beforeEach(() => {
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    client = new StripeClient();
  });

  function sign(body: string, ts: number, withSecret = secret): string {
    const sig = createHmac('sha256', withSecret).update(`${ts}.${body}`).digest('hex');
    return `t=${ts},v1=${sig}`;
  }

  it('合法签名通过', () => {
    const body = '{"id":"evt_1","type":"invoice.paid"}';
    const ts = Math.floor(Date.now() / 1000);
    expect(client.verifyWebhook(body, sign(body, ts))).toBe(true);
  });

  it('篡改 body 验签失败', () => {
    const ts = Math.floor(Date.now() / 1000);
    const header = sign('{"id":"evt_1"}', ts);
    expect(client.verifyWebhook('{"id":"evt_TAMPERED"}', header)).toBe(false);
  });

  it('错误 secret 验签失败', () => {
    const body = '{"id":"evt_1"}';
    const ts = Math.floor(Date.now() / 1000);
    expect(client.verifyWebhook(body, sign(body, ts, 'wrong_secret'))).toBe(false);
  });

  it('超出时间窗（重放）失败', () => {
    const body = '{"id":"evt_1"}';
    const oldTs = Math.floor(Date.now() / 1000) - 1000; // 16+ 分钟前
    expect(client.verifyWebhook(body, sign(body, oldTs))).toBe(false);
  });

  it('缺少 v1 / t 失败', () => {
    expect(client.verifyWebhook('{}', 't=123')).toBe(false);
    expect(client.verifyWebhook('{}', 'v1=abc')).toBe(false);
    expect(client.verifyWebhook('{}', '')).toBe(false);
  });

  it('无 secret 时 dev 放行', () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const c = new StripeClient();
    expect(c.verifyWebhook('{}', 'anything')).toBe(true);
  });
});

describe('StripeClient.enabled', () => {
  it('有 secret key 时 enabled', () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    expect(new StripeClient().enabled).toBe(true);
  });
  it('无 secret key 时 disabled', () => {
    delete process.env.STRIPE_SECRET_KEY;
    expect(new StripeClient().enabled).toBe(false);
  });
});
