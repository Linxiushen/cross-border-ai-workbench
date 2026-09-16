import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';
import { WebSearchService } from '../../modules/web-search/web-search.service';
import { gatherGrounding, groundingPromptBlock, groundedProvenance } from './tool-grounding';

/**
 * 专业级跨境电商子工具集 (10 个)。
 *
 * 设计原则 —— 与本项目"不编造数字"的红线一致：
 *   • 多数工具是**纯计算/规则**（FBA 费用、ACOS、补货点、定价、Listing 评分、关键词覆盖）：
 *     给定用户输入 → 确定性公式直接算出，无 LLM、无网络、不会幻觉。费率表标注为
 *     "标准费率估算，以你账户实际为准"，但给定费率后的**数学是精确的**。
 *   • 少数工具用 LLM 做文案/分析（差评回复、广告诊断、合规清单），并尽量用 web_search
 *     做 grounding；provenance 明确标注为 estimated / 需复核。
 *
 * 费率基线：美国站标准 FBA 2024 量级（仅作估算起点）。
 */

// ─────────────────────────────────────────────────────────────
//  共享：FBA / 佣金 费率估算（美国站，标准件，2024 量级）
// ─────────────────────────────────────────────────────────────

/** 品类佣金率（referral fee %）。未列出的品类回退 15%。 */
const REFERRAL_RATE: Record<string, number> = {
  default: 0.15,
  electronics: 0.08,
  computers: 0.08,
  camera: 0.08,
  'cell phone': 0.08,
  'video games': 0.15,
  toys: 0.15,
  home: 0.15,
  kitchen: 0.15,
  'home & kitchen': 0.15,
  beauty: 0.15,
  'health & household': 0.15,
  grocery: 0.08,
  clothing: 0.17,
  apparel: 0.17,
  shoes: 0.15,
  jewelry: 0.2,
  watches: 0.16,
  'sports & outdoors': 0.15,
  'tools & home improvement': 0.15,
  'pet supplies': 0.15,
  'office products': 0.15,
  baby: 0.15,
  automotive: 0.12,
  furniture: 0.15,
};

function referralRate(category?: string): number {
  if (!category) return REFERRAL_RATE.default;
  const k = category.toLowerCase().trim();
  for (const [name, rate] of Object.entries(REFERRAL_RATE)) {
    if (name !== 'default' && k.includes(name)) return rate;
  }
  return REFERRAL_RATE.default;
}

/**
 * FBA 配送费估算（美国站标准件，按计费重量 oz 粗分档）。简化但量级合理。
 * 输入 weightOz = 商品+包装的计费重量(盎司)。返回美元。
 */
function fbaFulfillmentFee(weightOz: number): number {
  const w = Math.max(0, weightOz);
  if (w <= 4) return 3.06;
  if (w <= 8) return 3.2;
  if (w <= 12) return 3.39;
  if (w <= 16) return 3.65; // small standard 上限
  // large standard：基础 + 每 4oz 递增（≈ $0.08）
  const lbs = w / 16;
  if (lbs <= 1.5) return 3.95 + Math.ceil((w - 16) / 4) * 0.08;
  if (lbs <= 3) return 5.5 + (lbs - 1.5) * 0.38;
  return 6.95 + Math.max(0, lbs - 3) * 0.16; // 3lb+ 每磅递增
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function num(v: any, fallback = 0): number {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

const ESTIMATE_PROV = (note: string) => ({
  source: 'estimated' as const,
  confidence: 0.7,
  freshness: undefined as any,
  note,
});

// ─────────────────────────────────────────────────────────────
//  1) fba_profit_calculator —— 纯计算
// ─────────────────────────────────────────────────────────────
@Injectable()
export class FbaProfitCalculatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'fba_profit_calculator',
    description:
      '亚马逊 FBA 利润测算器（纯计算，不编造）。输入 售价/进货成本/头程/重量/品类，确定性算出：佣金、FBA 配送费、' +
      '净利润、净利率、ROI、保本 ACOS。费率为美国站标准量级估算，标注 estimated。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    cache: { ttlSeconds: 600 },
    likelyFollowedBy: ['breakeven_acos', 'pricing_strategy'],
    input_schema: {
      type: 'object',
      properties: {
        sellPrice: { type: 'number', description: '售价 (USD)' },
        productCost: { type: 'number', description: '采购/制造单位成本 (USD)' },
        freightPerUnit: { type: 'number', description: '分摊到单件的头程物流成本 (USD)，可选' },
        weightOz: { type: 'number', description: '商品计费重量(盎司, 含包装)，用于估 FBA 配送费' },
        category: { type: 'string', description: '品类(如 electronics / clothing / home & kitchen)，用于佣金率' },
        adCostPerUnit: { type: 'number', description: '单件分摊广告费 (USD)，可选' },
        refundRatePct: { type: 'number', description: '退款率 %（按售价计提损失），可选' },
      },
      required: ['sellPrice', 'productCost'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const price = num(input.sellPrice);
    const cost = num(input.productCost);
    const freight = num(input.freightPerUnit);
    const weightOz = num(input.weightOz, 8);
    const adCost = num(input.adCostPerUnit);
    const refundPct = num(input.refundRatePct) / 100;
    if (price <= 0) throw new Error('sellPrice 必须 > 0');

    const refRate = referralRate(input.category);
    const referralFee = Math.max(0.3, round2(price * refRate));
    const fbaFee = round2(fbaFulfillmentFee(weightOz));
    const refundLoss = round2(price * refundPct);
    const totalCost = round2(cost + freight + referralFee + fbaFee + adCost + refundLoss);
    const netProfit = round2(price - totalCost);
    const netMargin = round2((netProfit / price) * 100);
    const investment = cost + freight;
    const roi = investment > 0 ? round2((netProfit / investment) * 100) : null;
    // 保本 ACOS：广告费占售价的最大可承受比例（净利=0 时）
    const profitBeforeAds = round2(price - (cost + freight + referralFee + fbaFee + refundLoss));
    const breakevenAcos = round2((profitBeforeAds / price) * 100);

    return {
      output: {
        inputs: { price, cost, freight, weightOz, category: input.category ?? null, adCost, refundPct },
        fees: { referralRatePct: round2(refRate * 100), referralFee, fbaFulfillmentFee: fbaFee, refundLoss },
        result: {
          netProfit,
          netMarginPct: netMargin,
          roiPct: roi,
          breakevenAcosPct: breakevenAcos,
          verdict: netMargin >= 20 ? '健康' : netMargin >= 10 ? '偏薄' : netMargin >= 0 ? '微利/高风险' : '亏损',
        },
        _note: 'FBA 配送费与佣金率为美国站标准量级估算；给定费率后的数学是精确的。请用你账户的真实费率复核。',
      },
      creditsCharged: 2,
      provenance: ESTIMATE_PROV('佣金率/FBA 费为标准费率表估算；净利/ROI/保本ACOS 为基于输入的精确计算。'),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  2) breakeven_acos —— 纯计算
// ─────────────────────────────────────────────────────────────
@Injectable()
export class BreakevenAcosTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'breakeven_acos',
    description:
      '广告保本 ACOS / 目标 ACOS 计算器（纯计算）。给定 售价 与 单件毛利(广告前)，算出保本 ACOS；' +
      '再给目标净利率，算出可承受的目标 ACOS。用于投放预算与竞价决策。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    cache: { ttlSeconds: 600 },
    input_schema: {
      type: 'object',
      properties: {
        sellPrice: { type: 'number', description: '售价 (USD)' },
        grossProfitBeforeAd: { type: 'number', description: '广告前单件毛利 (USD) = 售价 - 成本 - 佣金 - FBA - 退款损失' },
        targetNetMarginPct: { type: 'number', description: '期望净利率 %（可选，用于目标 ACOS）' },
      },
      required: ['sellPrice', 'grossProfitBeforeAd'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const price = num(input.sellPrice);
    const gp = num(input.grossProfitBeforeAd);
    if (price <= 0) throw new Error('sellPrice 必须 > 0');
    const breakeven = round2((gp / price) * 100);
    let targetAcos: number | null = null;
    if (input.targetNetMarginPct != null) {
      const targetProfit = price * (num(input.targetNetMarginPct) / 100);
      targetAcos = round2(((gp - targetProfit) / price) * 100);
    }
    return {
      output: {
        breakevenAcosPct: breakeven,
        targetAcosPct: targetAcos,
        guidance:
          `ACOS < ${breakeven}% 时这单广告盈利；= ${breakeven}% 保本；> 则亏。` +
          (targetAcos != null ? ` 要达到目标净利率，ACOS 应 ≤ ${targetAcos}%。` : ''),
      },
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 1, note: '纯公式计算，无估算成分。' },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  3) inventory_reorder_point —— 纯计算
// ─────────────────────────────────────────────────────────────
@Injectable()
export class InventoryReorderTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'inventory_reorder_point',
    description:
      '补货点 / 补货量 / 断货风险计算器（纯计算）。给定 日均销量、补货总时效(天)、安全库存天数、当前库存，' +
      '算出再订货点(ROP)、建议补货量、预计断货日。避免断货 & 滞销。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        avgDailySales: { type: 'number', description: '日均销量(件)' },
        leadTimeDays: { type: 'number', description: '补货总时效(下单到入仓可售, 天)' },
        safetyStockDays: { type: 'number', description: '安全库存天数(缓冲), 默认 14' },
        currentStock: { type: 'number', description: '当前可售库存(件), 可选' },
        coverDays: { type: 'number', description: '本次补货要覆盖的销售天数, 默认 60' },
      },
      required: ['avgDailySales', 'leadTimeDays'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const dps = num(input.avgDailySales);
    const lead = num(input.leadTimeDays);
    const safety = num(input.safetyStockDays, 14);
    const cover = num(input.coverDays, 60);
    const cur = num(input.currentStock, NaN);
    if (dps <= 0 || lead <= 0) throw new Error('avgDailySales 与 leadTimeDays 必须 > 0');
    const rop = Math.ceil(dps * (lead + safety));
    const reorderQty = Math.ceil(dps * (cover + lead));
    const out: any = {
      reorderPoint: rop,
      suggestedReorderQty: reorderQty,
      note: `库存降到 ${rop} 件时就该下单(覆盖 ${lead}天时效 + ${safety}天安全库存)；每次补 ~${reorderQty} 件可撑 ${cover} 天。`,
    };
    if (Number.isFinite(cur)) {
      const daysLeft = Math.floor(cur / dps);
      out.currentStock = cur;
      out.daysOfStockLeft = daysLeft;
      out.shouldReorderNow = cur <= rop;
      out.stockoutInDays = daysLeft;
      out.status = cur <= rop ? '⚠ 已到补货点，立即下单' : `安全，约 ${Math.max(0, daysLeft - lead - safety)} 天后到补货点`;
    }
    return {
      output: out,
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 1, note: '纯公式计算。' },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  4) pricing_strategy —— 计算 + 轻策略
// ─────────────────────────────────────────────────────────────
@Injectable()
export class PricingStrategyTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'pricing_strategy',
    description:
      '定价建议器（纯计算 + 区间策略）。给定 落地成本(含佣金/FBA/物流)、目标净利率、竞品价格区间，' +
      '算出保本价、目标价、建议价格带，并相对竞品给出卡位建议。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        landedCost: { type: 'number', description: '单件总成本(含采购+头程+佣金+FBA+退款), USD' },
        targetNetMarginPct: { type: 'number', description: '目标净利率 %, 默认 25' },
        competitorPrices: { type: 'array', items: { type: 'number' }, description: '竞品售价数组(USD), 可选' },
      },
      required: ['landedCost'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const landed = num(input.landedCost);
    const target = num(input.targetNetMarginPct, 25) / 100;
    if (landed <= 0) throw new Error('landedCost 必须 > 0');
    // 净利率定义在售价上：price = landed / (1 - margin)
    const breakeven = round2(landed);
    const targetPrice = round2(landed / Math.max(0.01, 1 - target));
    const comps: number[] = Array.isArray(input.competitorPrices)
      ? input.competitorPrices.map((x: any) => num(x)).filter((x: number) => x > 0)
      : [];
    let positioning: string | null = null;
    let band = { low: round2(targetPrice * 0.95), high: round2(targetPrice * 1.08) };
    if (comps.length) {
      const min = Math.min(...comps);
      const max = Math.max(...comps);
      const median = comps.sort((a, b) => a - b)[Math.floor(comps.length / 2)];
      band = { low: round2(Math.max(breakeven * 1.05, min)), high: round2(max) };
      positioning =
        targetPrice < median
          ? `目标价 $${targetPrice} 低于竞品中位 $${median} → 可走性价比卡位抢量。`
          : targetPrice > median
            ? `目标价 $${targetPrice} 高于竞品中位 $${median} → 需用差异化卖点/评价支撑溢价，否则建议下调到 $${median} 附近。`
            : `目标价 $${targetPrice} 与竞品中位持平 → 靠 Listing/评价/广告抢排名。`;
    }
    return {
      output: {
        breakevenPrice: breakeven,
        targetPrice,
        suggestedBand: band,
        competitors: comps.length ? { count: comps.length, min: Math.min(...comps), max: Math.max(...comps) } : null,
        positioning,
        _note: '保本/目标价为精确计算；卡位建议为规则化策略，非市场承诺。',
      },
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 0.95, note: '价格为公式计算；竞品需你提供真实数据。' },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  5) listing_quality_audit —— 规则评分
// ─────────────────────────────────────────────────────────────
@Injectable()
export class ListingQualityAuditTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'listing_quality_audit',
    description:
      'Listing 质量体检（规则评分，不编造）。按亚马逊最佳实践对 标题/五点/描述/图片数/关键词覆盖 打分(0-100)，' +
      '逐项给出具体问题与修改建议。纯规则，确定性。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    likelyFollowedBy: ['keyword_coverage_audit', 'listing_generate'],
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        bullets: { type: 'array', items: { type: 'string' }, description: '五点描述数组' },
        description: { type: 'string' },
        imageCount: { type: 'number' },
        keywords: { type: 'array', items: { type: 'string' }, description: '目标关键词(用于覆盖检查)' },
      },
      required: ['title'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const title = String(input.title ?? '');
    const bullets: string[] = Array.isArray(input.bullets) ? input.bullets.map(String) : [];
    const desc = String(input.description ?? '');
    const imageCount = num(input.imageCount, 0);
    const keywords: string[] = Array.isArray(input.keywords) ? input.keywords.map((k: any) => String(k).toLowerCase()) : [];
    const issues: string[] = [];
    let score = 100;
    const corpus = `${title} ${bullets.join(' ')} ${desc}`.toLowerCase();

    // 标题
    if (title.length < 80) { score -= 12; issues.push(`标题 ${title.length} 字符，偏短(建议 150-200，含核心词+卖点)`); }
    else if (title.length > 200) { score -= 6; issues.push(`标题 ${title.length} 字符，超 200 可能被截断`); }
    if (/[一-鿿　-〿]/.test(title)) { score -= 8; issues.push('标题含中文字符，面向英文市场需移除'); }
    // 五点
    if (bullets.length < 5) { score -= 14; issues.push(`五点只有 ${bullets.length} 条，建议补满 5 条`); }
    const shortB = bullets.filter((b) => b.length < 80).length;
    if (shortB > 0) { score -= shortB * 3; issues.push(`${shortB} 条五点过短(<80字符)，信息量不足`); }
    // 描述
    if (desc.length < 200) { score -= 10; issues.push('描述/A+ 内容过短(<200字符)，建议补充使用场景与卖点'); }
    // 图片
    if (imageCount < 6) { score -= (6 - imageCount) * 4; issues.push(`主图+副图共 ${imageCount} 张，建议 ≥7 张(含场景图/细节图/尺寸图/A+)`); }
    // 关键词覆盖
    let kwCoverage: { covered: string[]; missing: string[] } | null = null;
    if (keywords.length) {
      const covered = keywords.filter((k) => corpus.includes(k));
      const missing = keywords.filter((k) => !corpus.includes(k));
      kwCoverage = { covered, missing };
      if (missing.length) { score -= Math.min(20, missing.length * 4); issues.push(`未覆盖关键词: ${missing.join(', ')}`); }
    }
    score = Math.max(0, Math.min(100, score));
    return {
      output: {
        score,
        grade: score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D',
        issues: issues.length ? issues : ['未发现明显问题'],
        keywordCoverage: kwCoverage,
        checked: { titleLen: title.length, bullets: bullets.length, descLen: desc.length, imageCount },
      },
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 1, note: '规则化评分，确定性，无 LLM/编造。' },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  6) keyword_coverage_audit —— 文本分析
// ─────────────────────────────────────────────────────────────
@Injectable()
export class KeywordCoverageAuditTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'keyword_coverage_audit',
    description:
      '关键词埋词/覆盖与堆砌检查（文本分析，不编造）。给定 Listing 文本 + 目标关键词，输出每个词的出现次数、' +
      '覆盖率、是否过度堆砌(keyword stuffing)、以及未埋入的词。用于 SEO 优化。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Listing 全文(标题+五点+描述拼接)' },
        keywords: { type: 'array', items: { type: 'string' }, description: '目标关键词列表' },
      },
      required: ['text', 'keywords'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const text = String(input.text ?? '');
    const lc = text.toLowerCase();
    const totalWords = (text.trim().match(/\S+/g) ?? []).length || 1;
    const keywords: string[] = Array.isArray(input.keywords) ? input.keywords.map((k: any) => String(k)) : [];
    const perKw = keywords.map((kw) => {
      const k = kw.toLowerCase().trim();
      const count = k ? (lc.match(new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length : 0;
      return { keyword: kw, count, density: round2((count / totalWords) * 100), stuffed: count >= 4 };
    });
    const covered = perKw.filter((p) => p.count > 0);
    const missing = perKw.filter((p) => p.count === 0).map((p) => p.keyword);
    const stuffed = perKw.filter((p) => p.stuffed).map((p) => p.keyword);
    return {
      output: {
        totalWords,
        coverageRatePct: round2((covered.length / keywords.length) * 100),
        perKeyword: perKw,
        missing,
        overStuffed: stuffed,
        advice: [
          missing.length ? `补埋未覆盖词：${missing.join(', ')}` : '所有目标词均已覆盖',
          stuffed.length ? `以下词疑似堆砌(≥4次)，自然化：${stuffed.join(', ')}` : null,
        ].filter(Boolean),
      },
      creditsCharged: 2,
      provenance: { source: 'real', confidence: 1, note: '纯文本统计。' },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  7) review_response_writer —— LLM 文案(合规)
// ─────────────────────────────────────────────────────────────
@Injectable()
export class ReviewResponseWriterTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'review_response_writer',
    description:
      '差评/评论专业回复生成（LLM 文案）。给定 评论内容+星级，生成符合亚马逊政策的卖家回复：共情、给方案、' +
      '不利诱改评、不索要好评。返回 1-2 个语气版本。合规护栏会在联网可用时对齐最新亚马逊回复政策(2026)；' +
      '文案为 AI 生成，发布前请审阅。',
    avgDurationSec: 4,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        reviewText: { type: 'string', description: '买家评论原文' },
        rating: { type: 'number', description: '星级 1-5' },
        productName: { type: 'string', description: '产品名(可选)' },
        tone: { type: 'string', enum: ['professional', 'warm', 'concise'], description: '语气, 默认 professional' },
      },
      required: ['reviewText'],
    },
    estimateCredits: () => 15,
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    // 联网取「亚马逊卖家公开回复合规政策(2026)」最新口径——只用来收紧合规护栏，不改文案本身由 LLM 生成的属性。
    const g = await gatherGrounding(this.moduleRef, {
      query:
        'Amazon seller public review reply policy 2026 prohibited soliciting incentivizing review change communication guidelines',
      count: 4,
    });
    const policyBlock =
      g.source === 'web_search'
        ? `\n\n【最新平台回复合规政策参考——据此收紧合规判断，勿编造未出现的条款】${groundingPromptBlock(g, '平台回复合规政策')}`
        : '';

    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    const r = await structured.complete<{ responses: Array<{ tone: string; text: string }>; doNots: string[] }>({
      system:
        '你是资深亚马逊卖家客服。根据买家评论写专业、合规的公开回复。严守政策：' +
        '不得利诱/索要修改评价或好评、不承诺平台外补偿、不争辩。要：共情→致歉(若负面)→给具体解决方案→引导联系客服。' +
        '输出 1-2 个版本(不同语气)。所有文案中文，简洁可直接发布。' +
        policyBlock,
      user: JSON.stringify({
        rating: input.rating ?? null,
        productName: input.productName ?? null,
        tonePref: input.tone ?? 'professional',
        review: String(input.reviewText ?? '').slice(0, 1500),
      }),
      schema: {
        type: 'object',
        properties: {
          responses: {
            type: 'array',
            items: { type: 'object', properties: { tone: { type: 'string' }, text: { type: 'string' } }, required: ['tone', 'text'] },
          },
          doNots: { type: 'array', items: { type: 'string' } },
        },
        required: ['responses'],
      },
      model: 'sonnet',
      reasonTag: 'review_response_writer',
      tenantId: ctx.tenantId,
      maxRetries: 1,
    });
    if (!r.ok) return { output: { error: r.error }, creditsCharged: 0 };
    const policyNote =
      g.source === 'web_search'
        ? 'AI 生成文案，合规护栏已对齐联网检索到的最新亚马逊回复政策；发布前仍请人工审阅。'
        : 'AI 生成文案，发布前请人工审阅，确保符合最新亚马逊政策。';
    return {
      output: { ...r.data, _note: policyNote },
      artifacts: r.data.responses.map((x) => ({ kind: 'text' as const, text: `【${x.tone}】${x.text}` })),
      creditsCharged: 15,
      provenance: groundedProvenance(
        { source: 'estimated', confidence: 0.8, note: 'LLM 生成的合规回复文案，需人工审阅。' },
        g,
      ),
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  8) ppc_campaign_diagnosis —— 规则 + LLM
// ─────────────────────────────────────────────────────────────
@Injectable()
export class PpcCampaignDiagnosisTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ppc_campaign_diagnosis',
    description:
      '广告活动诊断（规则 + LLM）。给定真实广告指标(花费/销售额/ACOS/CTR/CVR/曝光/点击)，先用规则定位症结' +
      '(高ACOS/低CTR/低CVR/曝光不足)，再给出分优先级的优化动作。指标须你提供真实数据，工具不编造数字。',
    avgDurationSec: 4,
    preferredTier: 'sonnet',
    complexity: 'medium',
    likelyFollowedBy: ['breakeven_acos'],
    input_schema: {
      type: 'object',
      properties: {
        spend: { type: 'number' }, sales: { type: 'number' },
        impressions: { type: 'number' }, clicks: { type: 'number' }, orders: { type: 'number' },
        breakevenAcosPct: { type: 'number', description: '保本 ACOS %(可选, 用于判断盈亏)' },
      },
      required: ['spend', 'sales'],
    },
    estimateCredits: () => 12,
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const spend = num(input.spend), sales = num(input.sales);
    const impr = num(input.impressions), clicks = num(input.clicks), orders = num(input.orders);
    const acos = sales > 0 ? round2((spend / sales) * 100) : null;
    const ctr = impr > 0 ? round2((clicks / impr) * 100) : null;
    const cvr = clicks > 0 ? round2((orders / clicks) * 100) : null;
    const cpc = clicks > 0 ? round2(spend / clicks) : null;
    const beAcos = input.breakevenAcosPct != null ? num(input.breakevenAcosPct) : null;
    // 规则化症结
    const flags: string[] = [];
    if (acos != null && beAcos != null && acos > beAcos) flags.push(`ACOS ${acos}% > 保本 ${beAcos}% → 当前广告亏损`);
    if (ctr != null && ctr < 0.3) flags.push(`CTR ${ctr}% 偏低 → 主图/标题/价格吸引力不足或词不精准`);
    if (cvr != null && cvr < 8) flags.push(`CVR ${cvr}% 偏低 → Listing 转化弱(评价/价格/五点/A+)或流量不精准`);
    if (input.impressions != null && impr < 1000) flags.push('曝光不足 → 竞价/预算偏低或词太窄');

    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    const r = await structured.complete<{ diagnosis: string; actions: Array<{ priority: string; action: string }> }>({
      system:
        '你是亚马逊广告优化专家。基于给定的真实指标与已识别的规则化症结，输出简明诊断 + 分优先级(高/中/低)的' +
        '具体可执行动作(调竞价/加否定词/拆词/改Listing/调预算等)。只依据给定指标，不要编造未提供的数字。中文。',
      user: JSON.stringify({ metrics: { spend, sales, acos, ctr, cvr, cpc, impr, clicks, orders, beAcos }, ruleFlags: flags }),
      schema: {
        type: 'object',
        properties: {
          diagnosis: { type: 'string' },
          actions: { type: 'array', items: { type: 'object', properties: { priority: { type: 'string' }, action: { type: 'string' } }, required: ['priority', 'action'] } },
        },
        required: ['diagnosis', 'actions'],
      },
      model: 'sonnet',
      reasonTag: 'ppc_campaign_diagnosis',
      tenantId: ctx.tenantId,
      maxRetries: 1,
    });
    const metrics = { acos, ctr, cvr, cpc };
    if (!r.ok) return { output: { metrics, ruleFlags: flags, error: r.error }, creditsCharged: 0 };
    return {
      output: { metrics, ruleFlags: flags, ...r.data },
      creditsCharged: 12,
      provenance: {
        source: 'mixed', confidence: 0.85,
        note: '指标(ACOS/CTR/CVR)为你提供数据的精确计算；诊断与动作为 LLM 基于这些指标的建议。',
        breakdown: { metrics: 'real', diagnosis: 'estimated', actions: 'estimated' },
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  9) landed_cost_estimator —— 计算 + 可选关税 grounding
// ─────────────────────────────────────────────────────────────
@Injectable()
export class LandedCostEstimatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'landed_cost_estimator',
    description:
      '到岸/落地成本估算器(进口)。COGS + 头程运费 + 关税 + 目的国增值税/销售税 → 单件落地成本。' +
      '关税/税率若未提供，会用 web_search 查参考税率(标注 estimated，须以海关实际为准)。',
    avgDurationSec: 6,
    preferredTier: 'sonnet',
    complexity: 'medium',
    likelyFollowedBy: ['fba_profit_calculator', 'pricing_strategy'],
    input_schema: {
      type: 'object',
      properties: {
        unitCost: { type: 'number', description: '采购单价 (USD)' },
        freightPerUnit: { type: 'number', description: '分摊单件头程运费 (USD)' },
        dutyRatePct: { type: 'number', description: '进口关税率 %(已知则填, 不填则联网估)' },
        vatRatePct: { type: 'number', description: '目的国 VAT/销售税 %(可选)' },
        category: { type: 'string', description: '品类(用于联网估税率)' },
        destination: { type: 'string', description: '目的国, 默认 US' },
      },
      required: ['unitCost'],
    },
    estimateCredits: () => 10,
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any): Promise<MCPToolResult> {
    const cost = num(input.unitCost), freight = num(input.freightPerUnit);
    if (cost <= 0) throw new Error('unitCost 必须 > 0');
    let dutyRate = input.dutyRatePct != null ? num(input.dutyRatePct) : null;
    const vatRate = input.vatRatePct != null ? num(input.vatRatePct) : 0;
    const dest = String(input.destination ?? 'US');
    let dutyNote = dutyRate != null ? '用户提供的关税率' : null;
    let groundingUrls: string[] = [];

    if (dutyRate == null) {
      const web = this.moduleRef.get(WebSearchService, { strict: false });
      if (web?.isConfigured?.()) {
        try {
          const block = await web.groundingBlock(
            `${input.category ?? '该商品'} import duty rate to ${dest} 2024 customs tariff percentage`,
            { count: 4 },
          );
          if (block) {
            groundingUrls = block.results.map((x: any) => x.url).filter(Boolean).slice(0, 3);
            const m = block.text.match(/(\d{1,2}(?:\.\d)?)\s?%/);
            if (m) { dutyRate = parseFloat(m[1]); dutyNote = `联网检索估算(${block.provenance.provider})，须以海关实际为准`; }
          }
        } catch { /* ignore */ }
      }
      if (dutyRate == null) { dutyRate = 0; dutyNote = '未提供且联网未取到，按 0% 占位 — 请填真实税率'; }
    }

    const dutiable = cost + freight;
    const duty = round2(dutiable * (dutyRate! / 100));
    const vat = round2((dutiable + duty) * (vatRate / 100));
    const landed = round2(cost + freight + duty + vat);
    return {
      output: {
        breakdown: { unitCost: cost, freight, dutyRatePct: dutyRate, duty, vatRatePct: vatRate, vat },
        landedCostPerUnit: landed,
        dutyNote,
        sources: groundingUrls,
        _note: '关税/税率为估算，进口税以海关与你的 HS 编码实际为准。落地成本数学为精确计算。',
      },
      creditsCharged: 10,
      provenance: {
        source: dutyNote?.includes('用户') ? 'real' : 'estimated',
        confidence: dutyNote?.includes('用户') ? 0.95 : 0.5,
        note: dutyNote ?? '落地成本计算',
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────
//  10) compliance_checklist —— web_search grounded + LLM
// ─────────────────────────────────────────────────────────────
@Injectable()
export class ComplianceChecklistTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'compliance_checklist',
    description:
      '合规体检清单(品类准入/认证/标签/限用词)。给定 品类+目标市场，联网检索 + LLM 整理出：所需认证(如 FDA/CE/CPC/UL)、' +
      '标签与包装要求、常见限用/违禁词、平台政策风险点。结论为指导性参考，须以官方法规为准。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '品类/产品(如 儿童玩具 / LED 灯 / 美妆 / 含电池产品)' },
        marketplace: { type: 'string', description: '目标市场, 默认 US' },
      },
      required: ['category'],
    },
    estimateCredits: () => 18,
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const category = String(input.category ?? '').trim();
    const market = String(input.marketplace ?? 'US');
    if (!category) throw new Error('category 必填');
    const web = this.moduleRef.get(WebSearchService, { strict: false });
    let grounding: string | null = null;
    let urls: string[] = [];
    if (web?.isConfigured?.()) {
      try {
        const block = await web.groundingBlock(
          `${category} selling on Amazon ${market} required certification compliance labeling restricted 2024`,
          { count: 6 },
        );
        if (block) { grounding = block.text.slice(0, 4000); urls = block.results.map((x: any) => x.url).filter(Boolean).slice(0, 5); }
      } catch { /* ignore */ }
    }
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    const r = await structured.complete<{
      certifications: string[]; labeling: string[]; restrictedTerms: string[]; policyRisks: string[]; summary: string;
    }>({
      system:
        '你是跨境电商合规顾问。基于(若有)联网检索资料，整理该品类在目标市场上架的合规要点：所需认证/检测、标签与包装要求、' +
        '常见限用词与违禁宣称、平台政策风险。务实、具体。明确这是指导性参考，最终以官方法规与平台政策为准。中文。' +
        (grounding ? '\n以下是联网检索到的真实资料，请据此整理，不要编造法规条目：' : '\n(无联网资料，仅给通用性提示并提醒须自行核实官方来源)'),
      user: JSON.stringify({ category, marketplace: market, ...(grounding ? { real_web_context: grounding } : {}) }),
      schema: {
        type: 'object',
        properties: {
          certifications: { type: 'array', items: { type: 'string' } },
          labeling: { type: 'array', items: { type: 'string' } },
          restrictedTerms: { type: 'array', items: { type: 'string' } },
          policyRisks: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
        required: ['certifications', 'labeling', 'restrictedTerms', 'policyRisks', 'summary'],
      },
      model: 'sonnet',
      reasonTag: 'compliance_checklist',
      tenantId: ctx.tenantId,
      maxRetries: 1,
    });
    if (!r.ok) return { output: { error: r.error }, creditsCharged: 0 };
    return {
      output: { category, marketplace: market, ...r.data, sources: urls, _note: '指导性参考，须以官方法规/平台政策为准。' },
      creditsCharged: 18,
      provenance: {
        source: grounding ? 'mixed' : 'estimated',
        confidence: grounding ? 0.7 : 0.45,
        note: grounding
          ? 'LLM 基于联网检索资料整理；合规结论须以官方法规为准。'
          : '未联网，仅通用提示 — 务必自行核实官方来源。',
      },
    };
  }
}

/** 便于在 MCPModule 里批量注册。 */
export const ECOMMERCE_PRO_TOOLS = [
  FbaProfitCalculatorTool,
  BreakevenAcosTool,
  InventoryReorderTool,
  PricingStrategyTool,
  ListingQualityAuditTool,
  KeywordCoverageAuditTool,
  ReviewResponseWriterTool,
  PpcCampaignDiagnosisTool,
  LandedCostEstimatorTool,
  ComplianceChecklistTool,
] as const;
