/**
 * 品类标签 schema —— 框架做成**品类无关**:每个品类一套「维度 + 取值枚举 + 价格段」。
 * 斗柜(dresser)是文档里的示例,先内置;新增品类只需再加一个 TagSchema。
 *
 * 维度的 round 字段决定它从哪来:
 *   round 1 = 数据源(卖家精灵)字段已有,确定性映射(品牌/价格/销量/上架… 不在这里,是 Record 基础字段);
 *   round 2 = 数据源没有的**物理属性**,需打开亚马逊详情页/主图识别(浏览器 + Qwen-VL + LLM 抽取)。
 * 这里列的维度都是 round 2 的物理属性(round 1 的销售字段直接落在 Record 上)。
 */

export type TagDimType = 'enum' | 'number' | 'string' | 'boolean' | 'list';

export interface TagDimension {
  key: string; // 'material'
  label: string; // '材质'
  type: TagDimType;
  enum?: string[]; // enum/list 的标准取值(统一口径,避免标签发散)
  unit?: string; // 'inch'
  round: 1 | 2;
}

export interface PriceBand {
  label: string;
  min: number; // 含
  max: number; // 不含;最后一段用 Infinity
}

export interface TagSchema {
  key: string;
  label: string;
  dimensions: TagDimension[];
  priceBands: PriceBand[];
}

export const DRESSER_SCHEMA: TagSchema = {
  key: 'dresser',
  label: '斗柜 / Dresser & Chest of Drawers',
  priceBands: [
    { label: '<$100', min: 0, max: 100 },
    { label: '$100–150', min: 100, max: 150 },
    { label: '$150–200', min: 150, max: 200 },
    { label: '$200–300', min: 200, max: 300 },
    { label: '$300–500', min: 300, max: 500 },
    { label: '≥$500', min: 500, max: Infinity },
  ],
  dimensions: [
    { key: 'style', label: '风格', type: 'enum', round: 2,
      enum: ['Modern', 'Farmhouse', 'Industrial', 'Mid-Century', 'Coastal', 'Traditional', 'Boho', 'Rustic', 'Japandi', 'Glam'] },
    { key: 'productType', label: '产品类型', type: 'enum', round: 2,
      enum: ['Horizontal Dresser', 'Vertical Chest', 'Tallboy', 'Arched', 'Combo/Wardrobe', 'Nightstand-pair', 'Kids'] },
    { key: 'drawerCount', label: '抽屉数量', type: 'number', round: 2 },
    { key: 'drawerLayout', label: '抽屉布局', type: 'string', round: 2 }, // e.g. "2+3", "3-wide x 2-row"
    { key: 'material', label: '材质', type: 'enum', round: 2,
      enum: ['Solid Wood', 'Engineered Wood/MDF', 'Particle Board', 'Metal', 'Rattan/Wicker', 'Plastic', 'Fabric', 'Glass'] },
    { key: 'color', label: '颜色', type: 'enum', round: 2,
      enum: ['White', 'Black', 'Grey', 'Brown', 'Natural/Wood', 'Beige/Cream', 'Blue', 'Green', 'Pink', 'Multicolor'] },
    { key: 'width', label: '宽', type: 'number', unit: 'inch', round: 2 },
    { key: 'depth', label: '深', type: 'number', unit: 'inch', round: 2 },
    { key: 'height', label: '高', type: 'number', unit: 'inch', round: 2 },
    { key: 'features', label: '附加功能', type: 'list', round: 2,
      enum: ['mirror', 'usb_charging', 'led_light', 'felt_lining', 'silent_rail', 'anti_tip', 'lock'] },
  ],
};

export const TAG_SCHEMAS: Record<string, TagSchema> = {
  dresser: DRESSER_SCHEMA,
};

export function getTagSchema(key: string | null | undefined): TagSchema {
  return (key && TAG_SCHEMAS[key]) || DRESSER_SCHEMA;
}

/** 把价格落到价格段 label;价格缺失 → '未知' */
export function priceBandOf(schema: TagSchema, price: number | null | undefined): string {
  if (price == null || !isFinite(price) || price <= 0) return '未知';
  const b = schema.priceBands.find((b) => price >= b.min && price < b.max);
  return b?.label ?? '未知';
}
