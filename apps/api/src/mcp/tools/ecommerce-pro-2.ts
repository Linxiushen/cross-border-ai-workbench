import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';
import { WebSearchService } from '../../modules/web-search/web-search.service';
import { gatherGrounding, groundingPromptBlock, groundedProvenance } from './tool-grounding';

/**
 * 专业级跨境电商子工具集 · 第二批 (15 个)。延续第一批原则：
 * 多数为**纯计算/规则**(确定性、不编造)，少数 LLM/联网 grounding 并标注 provenance。
 * 费率基线：美国站标准量级，仅作估算起点。
 */

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function num(v: any, fallback = 0): number { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : fallback; }
function byteLen(s: string): number { return Buffer.byteLength(s ?? '', 'utf8'); }
function escapeRegExp(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const REAL = (note: string, conf = 1) => ({ source: 'real' as const, confidence: conf, note });
const EST = (note: string, conf = 0.7) => ({ source: 'estimated' as const, confidence: conf, note });

// ── 1) ppc_bid_calculator —— 纯计算 ────────────────────────────
@Injectable()
export class PpcBidCalculatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ppc_bid_calculator',
    description: '广告最高可承受竞价(Max CPC)计算器(纯计算)。由 目标ACOS × 客单价(AOV) × 转化率(CVR) 算出 maxCPC，并给保本竞价。用于设置关键词出价。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      targetAcosPct: { type: 'number', description: '目标 ACOS %' },
      aov: { type: 'number', description: '客单价/售价 (USD)' },
      cvrPct: { type: 'number', description: '转化率 %(下单/点击)' },
      breakevenAcosPct: { type: 'number', description: '保本 ACOS %(可选)' },
    }, required: ['targetAcosPct', 'aov', 'cvrPct'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const acos = num(input.targetAcosPct) / 100, aov = num(input.aov), cvr = num(input.cvrPct) / 100;
    if (aov <= 0 || cvr <= 0) throw new Error('aov 与 cvrPct 必须 > 0');
    const maxCpc = round2(acos * aov * cvr);
    const beCpc = input.breakevenAcosPct != null ? round2((num(input.breakevenAcosPct) / 100) * aov * cvr) : null;
    return { output: { maxCpc, breakevenCpc: beCpc, formula: 'maxCPC = 目标ACOS × 客单价 × 转化率',
      note: `按目标 ACOS ${input.targetAcosPct}%，单次点击最高出 $${maxCpc}；超过则 ACOS 失控。` },
      creditsCharged: 2, provenance: REAL('纯公式计算。') };
  }
}

// ── 2) tacos_analyzer —— 纯计算 ────────────────────────────────
@Injectable()
export class TacosAnalyzerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'tacos_analyzer',
    description: 'TACOS(总广告销售成本占比)分析(纯计算)。由 广告花费/总销售额 算 TACOS、ACOS、自然销售占比，并解读健康度与对广告依赖。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      adSpend: { type: 'number' }, totalSales: { type: 'number', description: '总销售额(广告+自然)' },
      adSales: { type: 'number', description: '广告带来的销售额(可选, 用于算 ACOS 与自然占比)' },
    }, required: ['adSpend', 'totalSales'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const spend = num(input.adSpend), total = num(input.totalSales), adSales = input.adSales != null ? num(input.adSales) : null;
    if (total <= 0) throw new Error('totalSales 必须 > 0');
    const tacos = round2((spend / total) * 100);
    const acos = adSales && adSales > 0 ? round2((spend / adSales) * 100) : null;
    const organicSales = adSales != null ? round2(total - adSales) : null;
    const organicPct = adSales != null ? round2((organicSales! / total) * 100) : null;
    return { output: { tacosPct: tacos, acosPct: acos, organicSales, organicSharePct: organicPct,
      health: tacos <= 10 ? '健康(自然流量强)' : tacos <= 20 ? '正常' : '偏高(过度依赖广告/利润承压)' },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 3) breakeven_units —— 纯计算 ───────────────────────────────
@Injectable()
export class BreakevenUnitsTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'breakeven_units',
    description: '保本销量计算器(纯计算)。固定成本(开模/认证/月费等) ÷ 单件贡献毛利 = 需卖多少件回本。给出保本销量与保本营收。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      fixedCosts: { type: 'number', description: '一次性/固定成本总额 (USD)' },
      sellPrice: { type: 'number' }, variableCostPerUnit: { type: 'number', description: '单件可变成本(采购+物流+平台费等)' },
    }, required: ['fixedCosts', 'sellPrice', 'variableCostPerUnit'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const fixed = num(input.fixedCosts), price = num(input.sellPrice), varc = num(input.variableCostPerUnit);
    const margin = price - varc;
    if (margin <= 0) return { output: { error: '单件贡献毛利 ≤ 0，无法保本(每卖一件都亏)' }, creditsCharged: 2, provenance: REAL('纯计算。') };
    const units = Math.ceil(fixed / margin);
    return { output: { unitContributionMargin: round2(margin), breakevenUnits: units, breakevenRevenue: round2(units * price),
      note: `每件贡献毛利 $${round2(margin)}，需卖 ${units} 件覆盖固定成本 $${fixed}。` },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 4) coupon_promo_roi —— 纯计算 ──────────────────────────────
@Injectable()
export class CouponPromoRoiTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'coupon_promo_roi',
    description: '优惠券/促销影响测算(纯计算)。给定 售价、当前单件净利、折扣%，算出折后单件净利、需要多少销量增幅才能维持同等总利润(保本放量门槛)。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      sellPrice: { type: 'number' }, currentUnitProfit: { type: 'number', description: '当前单件净利 (USD)' },
      discountPct: { type: 'number', description: '折扣 %' },
    }, required: ['sellPrice', 'currentUnitProfit', 'discountPct'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const price = num(input.sellPrice), profit = num(input.currentUnitProfit), disc = num(input.discountPct) / 100;
    const discountAmt = round2(price * disc);
    const newProfit = round2(profit - discountAmt);
    const upliftPct = newProfit > 0 ? round2((profit / newProfit - 1) * 100) : null;
    return { output: { discountAmount: discountAmt, newUnitProfit: newProfit,
      breakevenVolumeUpliftPct: upliftPct,
      verdict: newProfit <= 0 ? '折后亏损，慎用' : `折后单件利 $${newProfit}；销量至少+${upliftPct}% 才能维持同等总利润` },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 5) fba_storage_fee_estimator —— 纯计算(估费率) ─────────────
@Injectable()
export class FbaStorageFeeTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'fba_storage_fee_estimator',
    description: 'FBA 仓储费估算(纯计算, 费率为美标估值)。按 单件体积(立方英尺)×件数×月费率(旺季 Oct-Dec 翻倍) 估月仓储费；超 365 天加长期仓储附加费。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      volumeCubicFeet: { type: 'number', description: '单件体积(立方英尺)' }, units: { type: 'number' },
      peakSeason: { type: 'boolean', description: '是否旺季(10-12月), 默认 false' },
      ageDays: { type: 'number', description: '库龄(天), >365 加长期附加费' },
    }, required: ['volumeCubicFeet', 'units'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const vol = num(input.volumeCubicFeet), units = num(input.units), peak = !!input.peakSeason, age = num(input.ageDays);
    const rate = peak ? 2.4 : 0.87; // 标准件 off-peak/peak 量级
    const totalVol = vol * units;
    const monthly = round2(totalVol * rate);
    const longTerm = age > 365 ? round2(totalVol * 6.9) : 0; // 长期仓储附加(估)
    return { output: { totalVolumeCuFt: round2(totalVol), monthlyStorageFee: monthly, longTermSurcharge: longTerm,
      rateUsed: rate, _note: '费率为美国站标准件估值(旺季/平季)，以你账户实际为准。' },
      creditsCharged: 2, provenance: EST('FBA 仓储费率为标准估值；给定费率后数学精确。') };
  }
}

// ── 6) profit_margin_waterfall —— 纯计算 ───────────────────────
@Injectable()
export class ProfitWaterfallTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'profit_margin_waterfall',
    description: '利润瀑布拆解(纯计算)。从售价逐项扣 COGS/头程/关税/FBA/佣金/仓储/广告/退货损失，输出每一步累计与最终净利、净利率。一眼看清利润被谁吃掉。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      sellPrice: { type: 'number' }, cogs: { type: 'number' }, freight: { type: 'number' }, duty: { type: 'number' },
      fbaFee: { type: 'number' }, referralFee: { type: 'number' }, storage: { type: 'number' }, adCost: { type: 'number' }, returnLoss: { type: 'number' },
    }, required: ['sellPrice'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const price = num(input.sellPrice);
    if (price <= 0) throw new Error('sellPrice 必须 > 0');
    const steps: Array<{ item: string; cost: number; remaining: number }> = [];
    let remaining = price;
    const items: Array<[string, number]> = [
      ['COGS 采购', num(input.cogs)], ['头程运费', num(input.freight)], ['关税', num(input.duty)],
      ['FBA 配送费', num(input.fbaFee)], ['平台佣金', num(input.referralFee)], ['仓储费', num(input.storage)],
      ['广告费', num(input.adCost)], ['退货损失', num(input.returnLoss)],
    ];
    for (const [item, cost] of items) { if (cost > 0) { remaining = round2(remaining - cost); steps.push({ item, cost: round2(cost), remaining }); } }
    const net = round2(remaining), marginPct = round2((net / price) * 100);
    return { output: { sellPrice: price, steps, netProfit: net, netMarginPct: marginPct,
      biggestCost: steps.length ? steps.reduce((a, b) => (b.cost > a.cost ? b : a)).item : null },
      creditsCharged: 2, provenance: REAL('纯计算(给定各项成本)。') };
  }
}

// ── 7) dimensional_weight_calculator —— 纯计算 ─────────────────
@Injectable()
export class DimWeightCalculatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'dimensional_weight_calculator',
    description: '体积重(材积重)计算器(纯计算)。按 (长×宽×高)/除数 算体积重，与实重取大者为计费重。用于头程空运/快递报价核对。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      lengthIn: { type: 'number' }, widthIn: { type: 'number' }, heightIn: { type: 'number' },
      actualWeightLb: { type: 'number' }, divisor: { type: 'number', description: '体积重除数(in/lb 空运常用 139, 可改)' },
    }, required: ['lengthIn', 'widthIn', 'heightIn', 'actualWeightLb'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const l = num(input.lengthIn), w = num(input.widthIn), h = num(input.heightIn), aw = num(input.actualWeightLb), div = num(input.divisor, 139);
    const dim = round2((l * w * h) / div);
    const billable = Math.max(dim, aw);
    return { output: { dimWeightLb: dim, actualWeightLb: aw, billableWeightLb: round2(billable),
      basis: dim > aw ? '按体积重计费(货泡)' : '按实重计费', divisorUsed: div },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 8) roi_payback_calculator —— 纯计算 ────────────────────────
@Injectable()
export class RoiPaybackTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'roi_payback_calculator',
    description: '投资回本周期计算器(纯计算)。总投入 ÷ 单件净利 = 回本所需销量；再按日均销量算回本天数与年化 ROI。用于上新/备货决策。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      totalInvestment: { type: 'number', description: '总投入(货款+物流+开模+认证等)' },
      unitProfit: { type: 'number', description: '单件净利' }, avgDailySales: { type: 'number' },
    }, required: ['totalInvestment', 'unitProfit', 'avgDailySales'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const inv = num(input.totalInvestment), up = num(input.unitProfit), dps = num(input.avgDailySales);
    if (up <= 0 || dps <= 0) throw new Error('unitProfit 与 avgDailySales 必须 > 0');
    const units = Math.ceil(inv / up);
    const days = Math.ceil(units / dps);
    const annualProfit = up * dps * 365;
    const annualRoi = round2((annualProfit / inv) * 100);
    return { output: { paybackUnits: units, paybackDays: days, annualizedRoiPct: annualRoi,
      note: `约卖 ${units} 件 / ${days} 天回本；年化 ROI ≈ ${annualRoi}%。` },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 9) bundle_pricing_calculator —— 纯计算 ─────────────────────
@Injectable()
export class BundlePricingTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'bundle_pricing_calculator',
    description: '多件装/捆绑定价计算器(纯计算)。给定 单件成本、装量、目标净利率(及可选单件零售价)，算捆绑价、单件折合价与相对单买的省钱比例。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      unitCost: { type: 'number' }, packQty: { type: 'number' }, targetMarginPct: { type: 'number', description: '目标净利率 %, 默认 25' },
      singleUnitPrice: { type: 'number', description: '单买零售价(可选, 算省钱比例)' },
    }, required: ['unitCost', 'packQty'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const cost = num(input.unitCost), qty = num(input.packQty), m = num(input.targetMarginPct, 25) / 100;
    if (qty < 2) throw new Error('packQty 应 ≥ 2');
    const bundleCost = cost * qty;
    const bundlePrice = round2(bundleCost / Math.max(0.01, 1 - m));
    const perUnit = round2(bundlePrice / qty);
    const savingsPct = input.singleUnitPrice ? round2((1 - perUnit / num(input.singleUnitPrice)) * 100) : null;
    return { output: { bundlePrice, perUnitInBundle: perUnit, savingsVsSinglePct: savingsPct,
      note: `${qty} 件装定价 $${bundlePrice}(单件折合 $${perUnit})` + (savingsPct != null ? `，比单买省 ${savingsPct}%` : '') },
      creditsCharged: 2, provenance: REAL('纯计算。') };
  }
}

// ── 10) backend_search_terms_optimizer —— 规则/文本 ───────────
@Injectable()
export class BackendSearchTermsTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'backend_search_terms_optimizer',
    description: '后台搜索词(Search Terms)优化(规则/文本, 不编造)。检查 250 字节上限、去掉与标题/五点重复的词、去重、统计剩余可用字节，给出精简后的搜索词串。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      searchTerms: { type: 'string', description: '当前后台搜索词(空格分隔)' },
      titleAndBullets: { type: 'string', description: '标题+五点文本(用于去重, 前台已覆盖的词后台不必再放)' },
      maxBytes: { type: 'number', description: '字节上限, 默认 250' },
    }, required: ['searchTerms'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const maxBytes = num(input.maxBytes, 250);
    const front = new Set((String(input.titleAndBullets ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []));
    const words = String(input.searchTerms ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const seen = new Set<string>(); const kept: string[] = []; const droppedDup: string[] = []; const droppedFront: string[] = [];
    for (const w of words) {
      if (seen.has(w)) { droppedDup.push(w); continue; }
      if (front.has(w)) { droppedFront.push(w); continue; }
      seen.add(w); kept.push(w);
    }
    let optimized = kept.join(' ');
    while (byteLen(optimized) > maxBytes && kept.length) { kept.pop(); optimized = kept.join(' '); }
    return { output: {
      optimizedSearchTerms: optimized, byteCount: byteLen(optimized), maxBytes, remainingBytes: maxBytes - byteLen(optimized),
      removedDuplicates: [...new Set(droppedDup)], removedAlreadyInFrontend: [...new Set(droppedFront)],
      note: '后台搜索词无需重复前台(标题/五点)已有词；去重+去前台覆盖后更省字节。' },
      creditsCharged: 2, provenance: REAL('纯文本规则处理。') };
  }
}

// ── 11) restricted_words_checker —— 规则字典 ──────────────────
const RESTRICTED: Array<{ re: RegExp; why: string }> = [
  { re: /\b(cure|cures|treat|treats|heal|heals|prevent disease|fda approved|fda-approved)\b/i, why: '医疗/疗效宣称(需 FDA 等资质，违规高危)' },
  { re: /\b(best|best-selling|best seller|#1|number one|top rated|world'?s best)\b/i, why: '最高级/排名宣称(平台禁止未证实的"最佳/第一")' },
  { re: /\b(100%|guaranteed|guarantee|risk-?free|miracle|permanent)\b/i, why: '绝对化/保证类宣称(易触发审核)' },
  { re: /\b(eco-?friendly|biodegradable|non-?toxic|organic|natural)\b/i, why: '环保/无毒/有机宣称(需相应认证支撑)' },
  { re: /\b(anti-?bacterial|antibacterial|antiviral|kills? \d+%|disinfect)\b/i, why: '抗菌/杀菌宣称(EPA/药械监管)' },
  { re: /\b(amazon'?s choice|prime|lightning deal)\b/i, why: '平台标识/项目名(不可在 Listing 文案中冒用)' },
];
@Injectable()
export class RestrictedWordsCheckerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'restricted_words_checker',
    description: 'Listing 违禁/受限宣称词扫描(规则字典, 不编造)。扫描文本中医疗疗效、最高级("最佳/第一")、绝对化("100%/保证")、环保/抗菌等高危宣称，逐条给出命中与原因。指导性参考。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: { text: { type: 'string', description: 'Listing 文本(标题+五点+描述)' } }, required: ['text'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const text = String(input.text ?? '');
    const hits: Array<{ match: string; why: string }> = [];
    for (const { re, why } of RESTRICTED) { const m = text.match(re); if (m) hits.push({ match: m[0], why }); }
    return { output: { flagged: hits.length > 0, hits, count: hits.length,
      verdict: hits.length === 0 ? '未命中常见高危词(仍建议人工复核合规)' : `命中 ${hits.length} 处高危宣称，建议改写`,
      _note: '规则字典扫描，非法律意见；以官方法规/平台政策为准。' },
      creditsCharged: 2, provenance: REAL('规则字典匹配，确定性。') };
  }
}

// ── 12) title_builder —— 规则/文本 ───────────────────────────
@Injectable()
export class TitleBuilderTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'title_builder',
    description: '标题组装与体检(规则/文本)。按"品牌 + 核心词 + 关键特性"组装亚马逊标题，核对长度(≤200字符)、核心词前置、首字母大写，给出成稿与问题。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      brand: { type: 'string' }, coreKeyword: { type: 'string' }, features: { type: 'array', items: { type: 'string' } },
      maxLen: { type: 'number', description: '标题字符上限, 默认 200' },
    }, required: ['coreKeyword'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const maxLen = num(input.maxLen, 200);
    const parts = [input.brand, input.coreKeyword, ...(Array.isArray(input.features) ? input.features : [])].map((x) => String(x ?? '').trim()).filter(Boolean);
    let title = parts.join(' ');
    const issues: string[] = [];
    if (title.length > maxLen) { title = title.slice(0, maxLen).replace(/\s\S*$/, ''); issues.push(`超 ${maxLen} 字符，已截断`); }
    if (title.length < 80) issues.push('偏短(<80)，可再加核心特性/适用场景');
    if (input.coreKeyword && !new RegExp(`^${escapeRegExp(String(input.brand ?? '').trim())}\\s+${escapeRegExp(String(input.coreKeyword).trim())}`, 'i').test(title) && input.brand)
      issues.push('建议核心词紧跟品牌前置，利于权重');
    return { output: { title, length: title.length, issues: issues.length ? issues : ['结构合理'] },
      creditsCharged: 2, provenance: REAL('规则组装，确定性。') };
  }
}

// ── 13) competitor_listing_teardown —— web grounding + LLM ────
@Injectable()
export class CompetitorTeardownTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'competitor_listing_teardown',
    description: '竞品 Listing 拆解(联网 grounding + LLM)。给定竞品 ASIN/名称，联网检索其定位/价格带/卖点/差评弱点，输出可借鉴点与差异化切入。结论须复核，标 estimated。',
    avgDurationSec: 8, preferredTier: 'sonnet', complexity: 'high',
    likelyFollowedBy: ['listing_generate', 'pricing_strategy'],
    input_schema: { type: 'object', properties: {
      competitor: { type: 'string', description: '竞品 ASIN / 名称 / URL' }, marketplace: { type: 'string', description: '市场, 默认 US' },
    }, required: ['competitor'] },
    estimateCredits: () => 18,
  };
  constructor(private readonly moduleRef: ModuleRef) {}
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const comp = String(input.competitor ?? '').trim(); const market = String(input.marketplace ?? 'US');
    const web = this.moduleRef.get(WebSearchService, { strict: false });
    let grounding: string | null = null; let urls: string[] = [];
    if (web?.isConfigured?.()) { try { const b = await web.groundingBlock(`Amazon ${market} ${comp} product reviews price features complaints`, { count: 6 }); if (b) { grounding = b.text.slice(0, 4000); urls = b.results.map((x: any) => x.url).filter(Boolean).slice(0, 5); } } catch { /* ignore */ } }
    const s = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    if (!s) return { output: { error: 'LLM 未配置（StructuredOutputService 不可用）' }, creditsCharged: 0, provenance: EST('LLM 不可用，无法拆解竞品。') };
    const r = await s.complete<{ positioning: string; priceBand: string; strengths: string[]; weaknesses: string[]; differentiation: string[] }>({
      system: '你是亚马逊竞品分析师。基于(若有)联网资料拆解该竞品：定位、价格带、卖点优势、被差评诟病的弱点、我们可切入的差异化点。只依据资料，不编造具体数字。中文。'
        + (grounding ? '\n以下为联网检索资料：' : '\n(无联网资料，仅给方法性提示并提醒须核实)'),
      user: JSON.stringify({ competitor: comp, marketplace: market, ...(grounding ? { real_web_context: grounding } : {}) }),
      schema: { type: 'object', properties: { positioning: { type: 'string' }, priceBand: { type: 'string' },
        strengths: { type: 'array', items: { type: 'string' } }, weaknesses: { type: 'array', items: { type: 'string' } },
        differentiation: { type: 'array', items: { type: 'string' } } }, required: ['positioning', 'priceBand', 'strengths', 'weaknesses', 'differentiation'] },
      model: 'sonnet', reasonTag: 'competitor_teardown', tenantId: ctx.tenantId, maxRetries: 1,
    });
    if (!r.ok) return { output: { error: r.error }, creditsCharged: 0 };
    return { output: { competitor: comp, ...r.data, sources: urls, _note: 'AI 基于联网资料的分析，数字与结论须复核。' },
      creditsCharged: 18, provenance: { source: grounding ? 'mixed' : 'estimated', confidence: grounding ? 0.65 : 0.4, note: grounding ? 'LLM 基于联网资料拆解；需复核。' : '未联网，方法性提示。' } };
  }
}

// ── 14) customer_persona_builder —— web grounding + LLM ──────
@Injectable()
export class CustomerPersonaTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'customer_persona_builder',
    description: '目标客户画像生成(联网 grounding + LLM)。给定产品与已知痛点/评论，先联网检索真实买家评论/抱怨/购买理由，据此产出买家画像：人群特征、购买动机、核心顾虑、打动他们的卖点话术与场景。用于 Listing/广告定向。联网时结论基于真实评论信号(标 mixed)；未联网时为方法性推测(标 estimated)。',
    avgDurationSec: 6, preferredTier: 'sonnet', complexity: 'medium',
    input_schema: { type: 'object', properties: {
      product: { type: 'string' }, painPoints: { type: 'array', items: { type: 'string' } }, marketplace: { type: 'string' },
    }, required: ['product'] },
    estimateCredits: () => 12,
  };
  constructor(private readonly moduleRef: ModuleRef) {}
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const product = String(input.product ?? ''); const marketplace = String(input.marketplace ?? 'US');
    const g = await gatherGrounding(this.moduleRef, {
      query: `Amazon ${marketplace} ${product} customer reviews who buys complaints reasons to buy use cases`,
      market: marketplace, count: 6,
    });
    const grounded = g.source !== 'none';
    const groundingBlock = groundingPromptBlock(g, '真实买家评论与画像信号');
    const s = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    if (!s) return { output: { error: 'LLM 未配置（StructuredOutputService 不可用）' }, creditsCharged: 0, provenance: EST('LLM 不可用，无法生成客户画像。') };
    const r = await s.complete<{ demographics: string; motivations: string[]; objections: string[]; messaging: string[]; usageScenarios: string[] }>({
      system: '你是跨境电商用户研究专家。基于产品、痛点与(若有)真实买家评论资料，产出具体的目标买家画像：人群特征(年龄/性别/生活方式)、购买动机、核心顾虑/反对意见、能打动他们的卖点话术、典型使用场景。'
        + '人群特征、购买动机与核心顾虑须紧扣真实评论资料中的信号，不要编造比例/数字。具体可执行，中文。',
      user: JSON.stringify({ product, painPoints: input.painPoints ?? [], marketplace, real_web_context: groundingBlock }),
      schema: { type: 'object', properties: { demographics: { type: 'string' }, motivations: { type: 'array', items: { type: 'string' } },
        objections: { type: 'array', items: { type: 'string' } }, messaging: { type: 'array', items: { type: 'string' } }, usageScenarios: { type: 'array', items: { type: 'string' } } },
        required: ['demographics', 'motivations', 'objections', 'messaging'] },
      model: 'sonnet', reasonTag: 'customer_persona', tenantId: ctx.tenantId, maxRetries: 1,
    });
    if (!r.ok) return { output: { error: r.error }, creditsCharged: 0 };
    return {
      output: {
        ...r.data,
        ...(grounded ? { sources: { provider: g.provider ?? 'web', resultCount: g.resultCount } } : {}),
        _note: grounded ? 'AI 基于联网真实买家评论生成画像，作为洞察起点，结论须复核。' : 'AI 生成画像(未联网)，仅作方法性洞察起点。',
      },
      creditsCharged: 12,
      provenance: groundedProvenance({ source: 'estimated', confidence: grounded ? 0.7 : 0.65, note: 'LLM 生成的客户画像。' }, g),
    };
  }
}

// ── 15) negative_keyword_recommender —— 规则 + LLM ───────────
@Injectable()
export class NegativeKeywordTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'negative_keyword_recommender',
    description: '否定关键词推荐(规则 + LLM)。给定搜索词报告(每词 clicks/spend/orders)，规则先挑出"高点击高花费零转化"的烧钱词，再由 LLM 标出与产品不相关的词。降 ACOS、止血。',
    avgDurationSec: 4, preferredTier: 'sonnet', complexity: 'medium',
    likelyFollowedBy: ['ppc_campaign_diagnosis'],
    input_schema: { type: 'object', properties: {
      product: { type: 'string', description: '产品名(判断相关性)' },
      searchTerms: { type: 'array', description: '[{term, clicks, spend, orders}]', items: { type: 'object', properties: {
        term: { type: 'string' }, clicks: { type: 'number' }, spend: { type: 'number' }, orders: { type: 'number' } }, required: ['term'] } },
    }, required: ['searchTerms'] },
    estimateCredits: () => 10,
  };
  constructor(private readonly moduleRef: ModuleRef) {}
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const terms: any[] = Array.isArray(input.searchTerms) ? input.searchTerms : [];
    // 规则：clicks>=10 且 orders==0 → 烧钱无转化
    const wasters = terms.filter((t) => num(t.clicks) >= 10 && num(t.orders) === 0)
      .map((t) => ({ term: t.term, clicks: num(t.clicks), spend: round2(num(t.spend)), reason: '高点击零转化(烧钱)' }))
      .sort((a, b) => b.spend - a.spend);
    let irrelevant: string[] = [];
    const s = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    if (s && input.product && terms.length) {
      const r = await s.complete<{ irrelevant: string[] }>({
        system: '你是亚马逊广告优化师。给定产品和搜索词列表，挑出**与产品明显不相关**的词(应加否定)，只返回词，不要编造数据。中文。',
        user: JSON.stringify({ product: String(input.product), terms: terms.map((t) => t.term).slice(0, 80) }),
        schema: { type: 'object', properties: { irrelevant: { type: 'array', items: { type: 'string' } } }, required: ['irrelevant'] },
        model: 'sonnet', reasonTag: 'negative_keywords', tenantId: ctx.tenantId, maxRetries: 1,
      });
      if (r.ok) irrelevant = r.data.irrelevant;
    }
    return { output: { wastefulTerms: wasters, irrelevantTerms: irrelevant,
      totalWastedSpend: round2(wasters.reduce((a, b) => a + b.spend, 0)),
      recommendation: `建议把以上 ${wasters.length} 个烧钱词 + ${irrelevant.length} 个不相关词加入否定，预计每周止血 $${round2(wasters.reduce((a, b) => a + b.spend, 0))}。` },
      creditsCharged: 10, provenance: { source: 'mixed', confidence: 0.85, note: '烧钱词为你提供数据的规则判定(精确)；不相关词为 LLM 判断。', breakdown: { wastefulTerms: 'real', irrelevantTerms: 'estimated' } } };
  }
}

/** 第二批注册导出 */
export const ECOMMERCE_PRO_TOOLS_2 = [
  PpcBidCalculatorTool, TacosAnalyzerTool, BreakevenUnitsTool, CouponPromoRoiTool, FbaStorageFeeTool,
  ProfitWaterfallTool, DimWeightCalculatorTool, RoiPaybackTool, BundlePricingTool, BackendSearchTermsTool,
  RestrictedWordsCheckerTool, TitleBuilderTool, CompetitorTeardownTool, CustomerPersonaTool, NegativeKeywordTool,
] as const;
