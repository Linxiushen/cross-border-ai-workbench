/**
 * 渠道适配器接口 —— 每个平台一个 adapter，负责:
 *   1. validate(): 校验 master product 是否满足该平台要求（标题长度 / 必填属性 / 图片数等）
 *   2. transform(): 把 master product 转成平台特定的 payload
 *   3. publish(): 调用平台 API 真正上架（返回 externalId/Url）
 *
 * Adapter 是纯逻辑 + 受控 IO，validate/transform 可单测无副作用。
 */

export interface MasterProduct {
  sku: string;
  title: string;
  description: string;
  bulletPoints: string[];
  priceCents: number;
  currency: string;
  quantity: number;
  brand?: string | null;
  category?: string | null;
  images: string[];
  attributes: Record<string, any>;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];   // 阻断性
  warnings: string[]; // 非阻断
}

export interface PublishResult {
  externalId: string;
  externalUrl?: string;
}

export interface ChannelCapability {
  channel: string;
  validationAvailable: boolean;
  exportAvailable: boolean;
  publishingAvailable: boolean;
  reason: string;
}

export const PUBLISHING_UNAVAILABLE =
  '真实店铺发布尚未实现；当前仅提供本地格式校验、预览和渠道 JSON 导出。';

export interface ChannelAdapter {
  channel: string;
  capability(): ChannelCapability;
  /** 校验 master product 是否能上此渠道 */
  validate(product: MasterProduct): ValidationResult;
  /** 转成渠道 payload */
  transform(product: MasterProduct): Record<string, any>;
  /** 真正发布（调平台 API）。creds 由 service 注入 */
  publish(payload: Record<string, any>, creds: Record<string, any>): Promise<PublishResult>;
}

// ─── 共用校验 helper ───

export function baseValidate(p: MasterProduct, rules: {
  titleMax: number;
  titleMin?: number;
  minImages: number;
  maxImages: number;
  bulletMax?: number;
  requireBrand?: boolean;
  requiredAttrs?: string[];
}): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!p.title || p.title.trim().length < (rules.titleMin ?? 1)) errors.push('title is empty/too short');
  if (p.title && p.title.length > rules.titleMax) errors.push(`title exceeds ${rules.titleMax} chars (${p.title.length})`);
  if (!p.description || p.description.length < 20) warnings.push('description is short (<20 chars)');
  if (p.priceCents <= 0) errors.push('price must be > 0');
  if (p.quantity < 0) errors.push('quantity cannot be negative');
  if (p.images.length < rules.minImages) errors.push(`needs at least ${rules.minImages} image(s)`);
  if (p.images.length > rules.maxImages) warnings.push(`more than ${rules.maxImages} images; extra will be dropped`);
  if (rules.bulletMax && p.bulletPoints.length > rules.bulletMax) warnings.push(`more than ${rules.bulletMax} bullets; extra dropped`);
  if (rules.requireBrand && !p.brand) errors.push('brand is required for this channel');
  for (const attr of rules.requiredAttrs ?? []) {
    if (p.attributes[attr] == null) errors.push(`required attribute missing: ${attr}`);
  }

  return { ok: errors.length === 0, errors, warnings };
}
