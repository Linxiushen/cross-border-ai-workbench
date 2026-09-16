import { Injectable } from '@nestjs/common';
import { ChannelAdapter, MasterProduct, PublishResult, ValidationResult, baseValidate } from './types';

/**
 * Amazon adapter —— 转成 SP-API Listings Items 的 productType + attributes 格式.
 * Amazon 规则: 标题 ≤200, 5 个 bullet, 至少 1 主图, 需要 brand + category。
 */
@Injectable()
export class AmazonAdapter implements ChannelAdapter {
  channel = 'amazon';

  validate(p: MasterProduct): ValidationResult {
    const r = baseValidate(p, {
      titleMax: 200,
      titleMin: 10,
      minImages: 1,
      maxImages: 9,
      bulletMax: 5,
      requireBrand: true,
      requiredAttrs: [],
    });
    // Amazon 特定: 标题不能全大写
    if (p.title && p.title === p.title.toUpperCase() && p.title.length > 10) {
      r.warnings.push('Amazon discourages ALL-CAPS titles');
    }
    // 价格区间常识检查
    if (p.priceCents > 100000000) r.warnings.push('price > $1M, likely error');
    return r;
  }

  transform(p: MasterProduct): Record<string, any> {
    return {
      productType: mapCategory(p.category),
      requirements: 'LISTING',
      attributes: {
        item_name: [{ value: p.title.slice(0, 200), language_tag: 'en_US' }],
        brand: [{ value: p.brand ?? 'Generic' }],
        bullet_point: p.bulletPoints.slice(0, 5).map((b) => ({ value: b.slice(0, 500) })),
        product_description: [{ value: p.description }],
        list_price: [{ value: { Amount: p.priceCents / 100, CurrencyCode: p.currency } }],
        fulfillment_availability: [{ fulfillment_channel_code: 'DEFAULT', quantity: p.quantity }],
        main_product_image_locator: p.images[0] ? [{ media_location: p.images[0] }] : [],
        other_product_image_locator: p.images.slice(1, 9).map((url) => ({ media_location: url })),
        ...mapAttributes(p.attributes),
      },
    };
  }

  async publish(payload: Record<string, any>, creds: Record<string, any>): Promise<PublishResult> {
    // 真生产: PUT /listings/2021-08-01/items/{sellerId}/{sku}
    // 这里 mock —— 返回构造的 ASIN
    const fakeAsin = 'B0' + Math.random().toString(36).slice(2, 10).toUpperCase();
    return {
      externalId: fakeAsin,
      externalUrl: `https://www.amazon.com/dp/${fakeAsin}`,
    };
  }
}

function mapCategory(cat?: string | null): string {
  if (!cat) return 'PRODUCT';
  const map: Record<string, string> = {
    electronics: 'CONSUMER_ELECTRONICS',
    clothing: 'SHIRT',
    home: 'HOME',
    toys: 'TOYS_AND_GAMES',
  };
  return map[cat.toLowerCase()] ?? 'PRODUCT';
}

function mapAttributes(attrs: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  if (attrs.color) out.color = [{ value: attrs.color }];
  if (attrs.size) out.size = [{ value: attrs.size }];
  if (attrs.material) out.material = [{ value: attrs.material }];
  return out;
}
