import { Injectable } from '@nestjs/common';
import { ChannelAdapter, MasterProduct, PublishResult, ValidationResult, baseValidate, PUBLISHING_UNAVAILABLE } from './types';

/**
 * TikTok Shop adapter —— 转成 TikTok Shop API product/save 格式.
 * 规则: 标题 25-255 字, 至少 1 主图(必须方图), 描述 ≥30 字, 价格用最小货币单位字符串。
 */
@Injectable()
export class TikTokAdapter implements ChannelAdapter {
  channel = 'tiktok';

  capability() {
    return { channel: this.channel, validationAvailable: true, exportAvailable: true, publishingAvailable: false, reason: PUBLISHING_UNAVAILABLE };
  }

  validate(p: MasterProduct): ValidationResult {
    const r = baseValidate(p, {
      titleMax: 255,
      titleMin: 25, // TikTok 标题要够长
      minImages: 1,
      maxImages: 9,
      requireBrand: false,
    });
    if (!p.description || p.description.length < 30) r.errors.push('TikTok requires description ≥ 30 chars');
    if (!p.attributes.weight) r.warnings.push('package weight recommended for TikTok logistics');
    // baseValidate 已先算过 ok，这里追加 error 后需重算
    r.ok = r.errors.length === 0;
    return r;
  }

  transform(p: MasterProduct): Record<string, any> {
    return {
      product_name: p.title.slice(0, 255),
      description: `<p>${p.description}</p>` + p.bulletPoints.map((b) => `<p>• ${b}</p>`).join(''),
      category_id: mapCategory(p.category),
      brand_id: undefined,
      images: p.images.slice(0, 9).map((uri) => ({ uri })),
      skus: [
        {
          seller_sku: p.sku,
          price: {
            amount: String(p.priceCents),
            currency: p.currency,
          },
          inventory: [{ warehouse_id: 'DEFAULT', quantity: p.quantity }],
          sales_attributes: buildSalesAttrs(p.attributes),
        },
      ],
      package_weight: p.attributes.weight ? String(p.attributes.weight) : '0.5',
    };
  }

  async publish(payload: Record<string, any>, creds: Record<string, any>): Promise<PublishResult> {
    // 真生产: POST /product/202309/products （需 TikTok Shop access_token + shop_cipher 签名）
    throw new Error(PUBLISHING_UNAVAILABLE);
  }
}

function mapCategory(cat?: string | null): string {
  const map: Record<string, string> = {
    electronics: '601152', clothing: '601226', home: '601303', beauty: '601450',
  };
  return map[(cat ?? '').toLowerCase()] ?? '600001';
}

function buildSalesAttrs(attrs: Record<string, any>): any[] {
  const out: any[] = [];
  if (attrs.color) out.push({ attribute_id: 'color', attribute_name: 'Color', custom_value: attrs.color });
  if (attrs.size) out.push({ attribute_id: 'size', attribute_name: 'Size', custom_value: attrs.size });
  return out;
}
