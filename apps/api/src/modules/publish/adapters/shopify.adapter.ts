import { Injectable } from '@nestjs/common';
import { ChannelAdapter, MasterProduct, PublishResult, ValidationResult, baseValidate } from './types';

/**
 * Shopify adapter —— 转成 Shopify Admin API product create 格式.
 * Shopify 规则: 标题 ≤255, 不强制 brand, 价格用字符串小数, body_html 富文本。
 */
@Injectable()
export class ShopifyAdapter implements ChannelAdapter {
  channel = 'shopify';

  validate(p: MasterProduct): ValidationResult {
    return baseValidate(p, {
      titleMax: 255,
      titleMin: 1,
      minImages: 0, // Shopify 允许无图
      maxImages: 250,
      requireBrand: false,
    });
  }

  transform(p: MasterProduct): Record<string, any> {
    // bullet points 拼成 body_html 列表
    const bullets = p.bulletPoints.length
      ? `<ul>${p.bulletPoints.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
      : '';
    return {
      product: {
        title: p.title.slice(0, 255),
        body_html: `${escapeHtml(p.description)}${bullets}`,
        vendor: p.brand ?? '',
        product_type: p.category ?? '',
        tags: Object.values(p.attributes).filter((v) => typeof v === 'string').join(', '),
        images: p.images.map((src) => ({ src })),
        variants: [
          {
            sku: p.sku,
            price: (p.priceCents / 100).toFixed(2),
            inventory_quantity: p.quantity,
            inventory_management: 'shopify',
            ...(p.attributes.color || p.attributes.size
              ? { option1: p.attributes.color, option2: p.attributes.size }
              : {}),
          },
        ],
      },
    };
  }

  async publish(payload: Record<string, any>, creds: Record<string, any>): Promise<PublishResult> {
    // 真生产: POST https://{shop}.myshopify.com/admin/api/2024-01/products.json
    const shop = creds.shop ?? 'demo-shop';
    const id = Math.floor(Math.random() * 1e12).toString();
    return {
      externalId: id,
      externalUrl: `https://${shop}.myshopify.com/admin/products/${id}`,
    };
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
