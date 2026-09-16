import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';

/**
 * 专业级跨境电商子工具集 · 第四批 (6 个)。
 * 延续前三批原则：纯计算/规则为主（确定性、不编造）；启发式估算明确标 provenance=estimated 并写清模型依据，
 * 绝不把估算当真实市场数据。真实销量/份额仍需 SP-API / 卖家精灵。
 */

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function num(v: any, fallback = 0): number { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : fallback; }
const REAL = (note: string, conf = 1) => ({ source: 'real' as const, confidence: conf, note });
const EST = (note: string, conf = 0.55) => ({ source: 'estimated' as const, confidence: conf, note });

// ── 1) bsr_sales_estimator —— BSR → 月销量估算(启发式模型) ───────────────
// 公式: 月销 ≈ C·mult·BSR^(-0.6)。BSR-销量是品类相关的幂律, 这里用粗标定 + 品类系数, 给区间。
const BSR_CAT_MULT: Record<string, number> = {
  general: 1, electronics: 1.5, home_kitchen: 1.2, toys_games: 0.9, beauty: 1.3,
  sports_outdoors: 1.0, pet: 1.1, office: 0.8, tools: 0.9, baby: 1.0, grocery: 1.4, clothing: 1.2,
};
@Injectable()
export class BsrSalesEstimatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'bsr_sales_estimator',
    description:
      'BSR(Best Sellers Rank)→ 月销量估算(启发式模型, 非真实销量)。用幂律 月销≈C·品类系数·BSR^-0.6 给出月销量区间, 给了售价再估月营收。' +
      '用于快速判断一个排名的量级。⚠ 估算值, 真实销量需 SP-API/卖家精灵, 别据此当真实数据下单。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      bsr: { type: 'number', description: '类目 Best Sellers Rank(越小越畅销)' },
      category: { type: 'string', description: `品类(可选): ${Object.keys(BSR_CAT_MULT).join('/')}` },
      price: { type: 'number', description: '售价 USD(可选, 用于估月营收)' },
    }, required: ['bsr'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const bsr = Math.max(1, num(input.bsr));
    const mult = BSR_CAT_MULT[String(input.category ?? 'general').toLowerCase()] ?? 1;
    const mid = Math.round(3000 * mult * Math.pow(bsr, -0.6));
    const low = Math.max(0, Math.round(mid * 0.5));
    const high = Math.round(mid * 1.8);
    const price = input.price != null ? num(input.price) : null;
    return {
      output: {
        bsr, category: input.category ?? 'general',
        estMonthlyUnits: mid, estMonthlyUnitsRange: [low, high],
        estMonthlyRevenue: price ? round2(mid * price) : null,
        estMonthlyRevenueRange: price ? [round2(low * price), round2(high * price)] : null,
        model: '月销 ≈ 3000 × 品类系数 × BSR^-0.6（粗标定幂律）',
        note: `BSR ${bsr} 约 ${low}~${high} 件/月（中位 ${mid}）。⚠ 启发式估算, 非真实销量。`,
      },
      creditsCharged: 2,
      provenance: EST('BSR→销量幂律启发式模型, 非真实销量数据。真实数据需 SP-API/卖家精灵。'),
    };
  }
}

// ── 2) seasonality_planner —— 季节性 + 备货/促销日历(启发式) ─────────────
const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
// index: 1.0=年均水平。几个常见品类季节画像 + 通用。
const SEASON_PROFILES: Array<{ test: RegExp; name: string; idx: number[] }> = [
  { test: /玩具|toy|礼品|gift|圣诞|christmas|装饰|holiday/i, name: '礼品/玩具(Q4 旺)', idx: [0.7,0.7,0.8,0.8,0.9,0.9,1.0,1.0,1.1,1.3,1.8,1.9] },
  { test: /花园|garden|户外|outdoor|草坪|lawn|泳|pool|bbq|烧烤/i, name: '户外/花园(春夏旺)', idx: [0.6,0.7,1.0,1.3,1.5,1.5,1.4,1.2,1.0,0.8,0.6,0.6] },
  { test: /健身|fitness|减肥|gym|瑜伽|yoga|运动/i, name: '健身(年初+春旺)', idx: [1.6,1.3,1.2,1.1,1.0,0.9,0.8,0.8,0.9,1.0,0.9,0.8] },
  { test: /开学|school|文具|office|背包|backpack/i, name: '开学季(夏末旺)', idx: [0.9,0.8,0.8,0.8,0.9,1.0,1.4,1.7,1.2,0.9,0.8,0.9] },
  { test: /取暖|heater|保暖|羽绒|coat|围巾|scarf|加湿/i, name: '冬季品(秋冬旺)', idx: [1.4,1.1,0.9,0.7,0.6,0.5,0.5,0.6,0.8,1.1,1.4,1.6] },
];
@Injectable()
export class SeasonalityPlannerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'seasonality_planner',
    description:
      '季节性需求 + 备货/促销日历(启发式)。给品类/产品词 + 当前月 + 备货提前期, 输出 12 个月季节指数、旺季月份、以及"现在该不该备货/促销"。' +
      '⚠ 通用季节模型, 具体品类建议用 web_search / Google Trends 校准。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      product: { type: 'string', description: '品类或产品关键词' },
      currentMonth: { type: 'number', description: '当前月 1-12(可选, 默认据语境)' },
      leadTimeDays: { type: 'number', description: '生产+头程总提前期天数(可选, 默认45)' },
    }, required: ['product'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const product = String(input.product ?? '');
    const prof = SEASON_PROFILES.find((p) => p.test.test(product));
    const idx = prof ? prof.idx : new Array(12).fill(1.0);
    const cm = Math.min(12, Math.max(1, num(input.currentMonth, 0))) || null;
    const lead = num(input.leadTimeDays, 45);
    const leadMonths = Math.max(1, Math.round(lead / 30));
    const peakMonths = idx
      .map((v, i) => ({ m: i + 1, v }))
      .filter((x) => x.v >= Math.max(...idx) - 0.15)
      .map((x) => MONTHS[x.m - 1]);
    let advice: string | null = null;
    if (cm) {
      const targetM = ((cm - 1 + leadMonths) % 12) + 1; // 现在下单, 到货大约对应的月份
      const targetIdx = idx[targetM - 1];
      advice =
        `现在(${MONTHS[cm - 1]})下单, 提前期约 ${leadMonths} 个月, 到货大约 ${MONTHS[targetM - 1]}(季节指数 ${targetIdx.toFixed(2)})。` +
        (targetIdx >= 1.2 ? '→ 旺季前, 建议加大备货。' : targetIdx <= 0.8 ? '→ 淡季, 控制备货避免积压。' : '→ 平季, 常规备货。');
    }
    return {
      output: {
        product, profile: prof ? prof.name : '通用(无显著季节性/未匹配到画像)',
        monthlyIndex: MONTHS.map((m, i) => ({ month: m, index: idx[i] })),
        peakMonths, leadTimeMonths: leadMonths, currentMonth: cm, advice,
        note: prof ? `匹配季节画像: ${prof.name}` : '未匹配到品类画像, 用平季处理; 建议 web_search/Google Trends 校准。',
      },
      creditsCharged: 2,
      provenance: EST('通用季节性启发式模型, 非该 ASIN 的真实历史曲线。'),
    };
  }
}

// ── 3) competitor_price_position —— 价格定位(纯计算) ──────────────────────
@Injectable()
export class CompetitorPricePositionTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'competitor_price_position',
    description: '竞品价格定位(纯计算)。给你的售价 + 一组竞品价格, 算出最低/中位/最高、你的分位、与中位/最低的价差%、定位(低/中/高价)与建议。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      myPrice: { type: 'number' },
      competitorPrices: { type: 'array', items: { type: 'number' }, description: '竞品价格数组 USD' },
    }, required: ['myPrice', 'competitorPrices'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const my = num(input.myPrice);
    const comps = (Array.isArray(input.competitorPrices) ? input.competitorPrices : []).map((x: any) => num(x)).filter((x: number) => x > 0).sort((a: number, b: number) => a - b);
    if (my <= 0 || comps.length === 0) throw new Error('myPrice 必须>0 且 competitorPrices 至少一个有效价');
    const min = comps[0], max = comps[comps.length - 1];
    const median = comps.length % 2 ? comps[(comps.length - 1) / 2] : round2((comps[comps.length / 2 - 1] + comps[comps.length / 2]) / 2);
    const below = comps.filter((p: number) => p < my).length;
    const percentile = Math.round((below / comps.length) * 100);
    const gapMedianPct = round2(((my - median) / median) * 100);
    const positioning = my <= min ? '最低价' : my < median ? '偏低价' : my === median ? '中位价' : my <= max ? '偏高价' : '最高价';
    const advice =
      positioning === '最低价' || positioning === '偏低价'
        ? '价格有竞争力, 但注意别陷入逐底价格战——确认仍守住利润底线, 可靠差异化/捆绑跳出比价。'
        : positioning === '最高价' || positioning === '偏高价'
        ? '溢价定位——必须有看得见的差异化(评分/卖点/品牌/赠品)支撑, 否则转化会被低价分流。'
        : '中位定位——靠 listing 质量/评分/广告抢转化, 价格不是劣势也不是优势。';
    return {
      output: {
        myPrice: my, competitorMin: min, competitorMedian: median, competitorMax: max,
        myPercentile: percentile, gapToMedianPct: gapMedianPct, positioning, advice,
        note: `你 $${my} 处在竞品价格带的第 ${percentile} 分位(${positioning}); 较中位 ${gapMedianPct > 0 ? '高' : '低'} ${Math.abs(gapMedianPct)}%。`,
      },
      creditsCharged: 2,
      provenance: REAL('对你提供的价格做纯统计计算。'),
    };
  }
}

// ── 4) inventory_health_score —— 库存健康度(纯计算) ──────────────────────
@Injectable()
export class InventoryHealthScoreTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'inventory_health_score',
    description:
      '库存健康度评分(纯计算)。给日均销量、在仓库存、在途、提前期, 算可售天数、断货风险、积压风险(对标 FBA 长期仓储 181 天)、0-100 健康分与行动建议。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      dailySales: { type: 'number', description: '日均销量(件)' },
      onHand: { type: 'number', description: '在仓可用库存(件)' },
      inbound: { type: 'number', description: '在途/即将入仓(件, 可选)' },
      leadTimeDays: { type: 'number', description: '补货提前期天数(可选, 默认45)' },
    }, required: ['dailySales', 'onHand'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const dps = num(input.dailySales), onHand = num(input.onHand), inbound = num(input.inbound, 0), lead = num(input.leadTimeDays, 45);
    if (dps <= 0) return { output: { error: 'dailySales 必须 > 0' }, creditsCharged: 2, provenance: REAL('纯计算。') };
    const cover = round2(onHand / dps);
    const coverWithInbound = round2((onHand + inbound) / dps);
    const stockoutRisk = cover < lead ? '高(可售天数 < 提前期, 补货来不及)' : cover < lead * 1.5 ? '中(接近提前期, 该补货)' : '低';
    const excessRisk = cover > 181 ? '高(超 FBA 长期仓储阈值, 将产生长期仓储费)' : cover > 90 ? '中(偏多, 占用现金)' : '低';
    // 健康分: 目标可售 60-90 天最佳, 低于提前期或 >181 天扣分。
    let score = 100;
    if (cover < lead) score -= Math.min(60, (lead - cover) / lead * 60);
    if (cover > 90) score -= Math.min(40, (cover - 90) / 90 * 40);
    score = Math.max(0, Math.round(score));
    const action =
      cover < lead ? `🔴 立即补货(可售仅 ${cover} 天 < 提前期 ${lead} 天), 缺口需空运或加急。`
      : cover < lead * 1.5 ? `🟠 尽快下单补货(可售 ${cover} 天, 留足提前期 ${lead} 天)。`
      : cover > 181 ? `🟡 清库存(可售 ${cover} 天, 已触发长期仓储费), 用促销/捆绑/移除加速周转。`
      : `🟢 健康(可售 ${cover} 天), 维持常规补货节奏。`;
    return {
      output: { daysOfCover: cover, daysOfCoverWithInbound: coverWithInbound, stockoutRisk, excessRisk, healthScore: score, action,
        note: `可售 ${cover} 天(含在途 ${coverWithInbound} 天); 健康分 ${score}/100。` },
      creditsCharged: 2,
      provenance: REAL('对你提供的库存/销量做纯计算; FBA 181 天为 2026 长期仓储阈值。'),
    };
  }
}

// ── 5) return_rate_diagnoser —— 退货率诊断(基准对标) ────────────────────
const RETURN_BENCH: Record<string, [number, number]> = {
  general: [5, 8], electronics: [8, 12], clothing: [20, 30], shoes: [25, 35], home_kitchen: [6, 10],
  toys_games: [5, 9], beauty: [4, 8], furniture: [10, 18], jewelry: [8, 14],
};
@Injectable()
export class ReturnRateDiagnoserTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'return_rate_diagnoser',
    description:
      '退货率诊断(基准对标)。给你的退货率% + 品类(+可选 top 退货原因), 对标品类行业基准, 判断是否偏高、可能的根因桶(尺寸/质量/描述不符/物流损)与改法。' +
      '⚠ 行业基准为估算区间, 仅作参照。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      returnRatePct: { type: 'number', description: '你的退货率 %' },
      category: { type: 'string', description: `品类(可选): ${Object.keys(RETURN_BENCH).join('/')}` },
      topReasons: { type: 'array', items: { type: 'string' }, description: '高频退货原因(可选, 自由文本)' },
    }, required: ['returnRatePct'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const rate = num(input.returnRatePct);
    const cat = String(input.category ?? 'general').toLowerCase();
    const [lo, hi] = RETURN_BENCH[cat] ?? RETURN_BENCH.general;
    const verdict = rate <= hi ? (rate <= lo ? '优于行业基准' : '行业正常区间') : rate <= hi * 1.5 ? '偏高(高于基准上限)' : '显著偏高(需立即排查)';
    const reasons = (Array.isArray(input.topReasons) ? input.topReasons : []).map((x: any) => String(x));
    const blob = reasons.join(' ');
    const causes: string[] = [];
    if (/尺寸|size|大小|不合身|偏小|偏大|fit/i.test(blob)) causes.push('尺寸/合身问题 → 加尺码表/实物对比图/详情页明确尺寸');
    if (/质量|坏|破|碎|不工作|defect|broken|quality/i.test(blob)) causes.push('质量缺陷 → 查供应商批次/加质检/改材质');
    if (/不符|不一样|描述|图片|expect|different|描述不符/i.test(blob)) causes.push('与描述不符 → 修正 listing 文案/主图, 别夸大');
    if (/物流|包装|运输|damaged|packaging|破损/i.test(blob)) causes.push('物流/包装破损 → 加固包装/换物流');
    if (causes.length === 0) causes.push('未给退货原因 → 先从 退货报告/差评/voc_tag 提取根因再针对性改');
    return {
      output: { returnRatePct: rate, category: cat, benchmarkRange: [lo, hi], verdict, likelyCauses: causes,
        note: `退货率 ${rate}% vs ${cat} 行业基准 ${lo}-${hi}% → ${verdict}。` },
      creditsCharged: 2,
      provenance: EST('行业退货率基准为估算区间; 你的退货率为输入真实值, 对标计算确定。', 0.6),
    };
  }
}

// ── 6) ltv_estimator —— 客户终身价值(纯计算) ────────────────────────────
@Injectable()
export class LtvEstimatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ltv_estimator',
    description:
      '客户终身价值(LTV)与 LTV:CAC(纯计算)。由 客单价×毛利率×年复购次数×留存年数 估 LTV; 给了获客成本(CAC)再算 LTV:CAC 比(≥3 健康)。用于判断能花多少钱获客。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {
      aov: { type: 'number', description: '客单价 USD' },
      grossMarginPct: { type: 'number', description: '毛利率 %' },
      purchasesPerYear: { type: 'number', description: '年复购次数' },
      retentionYears: { type: 'number', description: '平均留存年数' },
      cac: { type: 'number', description: '获客成本 USD(可选)' },
    }, required: ['aov', 'grossMarginPct', 'purchasesPerYear', 'retentionYears'] },
    estimateCredits: () => 2,
  };
  async execute(input: any): Promise<MCPToolResult> {
    const aov = num(input.aov), gm = num(input.grossMarginPct) / 100, ppy = num(input.purchasesPerYear), yrs = num(input.retentionYears);
    if (aov <= 0 || gm <= 0) throw new Error('aov 与 grossMarginPct 必须 > 0');
    const ltv = round2(aov * gm * ppy * yrs);
    const cac = input.cac != null ? num(input.cac) : null;
    const ratio = cac && cac > 0 ? round2(ltv / cac) : null;
    const health = ratio == null ? null : ratio >= 3 ? '健康(≥3, 获客高效)' : ratio >= 1 ? '偏低(1-3, 获客成本偏高, 优化转化/复购)' : '亏损(<1, 获客成本 > 终身价值)';
    return {
      output: { ltv, ltvToCac: ratio, health, maxAffordableCac: round2(ltv / 3),
        note: `LTV ≈ $${ltv}` + (ratio != null ? `; LTV:CAC = ${ratio}(${health})` : `; 按 3:1 健康线, 单客最多花 $${round2(ltv / 3)} 获客。`) },
      creditsCharged: 2,
      provenance: REAL('纯计算(简化 LTV 模型: 客单×毛利×年复购×留存年数)。'),
    };
  }
}

export const ECOMMERCE_PRO_TOOLS_4 = [
  BsrSalesEstimatorTool,
  SeasonalityPlannerTool,
  CompetitorPricePositionTool,
  InventoryHealthScoreTool,
  ReturnRateDiagnoserTool,
  LtvEstimatorTool,
];
