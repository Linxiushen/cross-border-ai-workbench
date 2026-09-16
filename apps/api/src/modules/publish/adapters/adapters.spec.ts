import { describe, it, expect } from 'vitest';
import { AmazonAdapter } from './amazon.adapter';
import { ShopifyAdapter } from './shopify.adapter';
import { TikTokAdapter } from './tiktok.adapter';
import { MasterProduct } from './types';

const base: MasterProduct = {
  sku: 'SKU-1',
  title: 'Premium Wireless Earbuds with Noise Cancellation',
  description: 'High quality wireless earbuds with active noise cancellation and long battery life for everyday use.',
  bulletPoints: ['ANC', '8h battery', 'IPX5', 'Fast charge', 'Bluetooth 5.3'],
  priceCents: 4999,
  currency: 'USD',
  quantity: 100,
  brand: 'Acme',
  category: 'electronics',
  images: ['https://cdn.x/1.jpg', 'https://cdn.x/2.jpg'],
  attributes: { color: 'Black', size: 'One Size', weight: 0.2 },
};

describe('AmazonAdapter', () => {
  const a = new AmazonAdapter();
  it('valid product passes', () => {
    expect(a.validate(base).ok).toBe(true);
  });
  it('missing brand fails (Amazon requires)', () => {
    const r = a.validate({ ...base, brand: null });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('brand'))).toBe(true);
  });
  it('title too long fails', () => {
    const r = a.validate({ ...base, title: 'x'.repeat(250) });
    expect(r.ok).toBe(false);
  });
  it('no images fails', () => {
    expect(a.validate({ ...base, images: [] }).ok).toBe(false);
  });
  it('ALL CAPS title warns', () => {
    const r = a.validate({ ...base, title: 'WIRELESS EARBUDS PREMIUM ANC' });
    expect(r.warnings.some((w) => w.includes('CAPS'))).toBe(true);
  });
  it('transform 产出 SP-API attributes 结构', () => {
    const payload = a.transform(base);
    expect(payload.attributes.item_name[0].value).toContain('Earbuds');
    expect(payload.attributes.brand[0].value).toBe('Acme');
    expect(payload.attributes.bullet_point).toHaveLength(5);
    expect(payload.attributes.list_price[0].value.Amount).toBe(49.99);
  });
  it('publish 返回 ASIN', async () => {
    const r = await a.publish(a.transform(base), {});
    expect(r.externalId).toMatch(/^B0/);
    expect(r.externalUrl).toContain('amazon.com');
  });
});

describe('ShopifyAdapter', () => {
  const s = new ShopifyAdapter();
  it('允许无图', () => {
    expect(s.validate({ ...base, images: [] }).ok).toBe(true);
  });
  it('不强制 brand', () => {
    expect(s.validate({ ...base, brand: null }).ok).toBe(true);
  });
  it('transform 产出 product.variants', () => {
    const p = s.transform(base);
    expect(p.product.title).toContain('Earbuds');
    expect(p.product.variants[0].sku).toBe('SKU-1');
    expect(p.product.variants[0].price).toBe('49.99');
    expect(p.product.body_html).toContain('<ul>');
  });
  it('description HTML 转义', () => {
    const p = s.transform({ ...base, description: 'a < b & c > d' });
    expect(p.product.body_html).toContain('&lt;');
    expect(p.product.body_html).toContain('&amp;');
  });
  it('publish 返回 shopify id', async () => {
    const r = await s.publish(s.transform(base), { shop: 'myshop' });
    expect(r.externalUrl).toContain('myshop.myshopify.com');
  });
});

describe('TikTokAdapter', () => {
  const t = new TikTokAdapter();
  it('短标题(<25)失败', () => {
    const r = t.validate({ ...base, title: 'Short' });
    expect(r.ok).toBe(false);
  });
  it('短描述(<30)失败', () => {
    const r = t.validate({ ...base, description: 'tiny' });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('30'))).toBe(true);
  });
  it('缺重量 warn', () => {
    const r = t.validate({ ...base, attributes: { color: 'Black' } });
    expect(r.warnings.some((w) => w.includes('weight'))).toBe(true);
  });
  it('transform 产出 skus + price 最小单位', () => {
    const p = t.transform(base);
    expect(p.product_name).toContain('Earbuds');
    expect(p.skus[0].price.amount).toBe('4999');
    expect(p.skus[0].seller_sku).toBe('SKU-1');
  });
  it('sales_attributes 映射 color/size', () => {
    const p = t.transform(base);
    const attrs = p.skus[0].sales_attributes;
    expect(attrs.some((a: any) => a.attribute_id === 'color')).toBe(true);
  });
  it('publish 返回 tiktok id', async () => {
    const r = await t.publish(t.transform(base), {});
    expect(r.externalUrl).toContain('tiktok.com');
  });
});
