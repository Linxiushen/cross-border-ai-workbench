import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolDefinition, MCPToolResult } from '../mcp.types';

/**
 * 专业级跨境电商子工具集 —— 第三批 (10 个,进阶/战略级)。
 *
 * 比前两批的"单件费用计算器"更上一层:统计实验设计、投放时段优化、库存预算分配、
 * 价格弹性模拟、评价节奏规划、现金流跑道、TACOS 目标、关键词优先级矩阵、利润优先重定价、
 * 新品冲榜模拟。
 *
 * 红线一致:全部是**确定性计算/规则/统计**,给定用户输入直接算出,无 LLM、无网络、不编造。
 * 用到的行业默认值(转化率、评价率、佣金率等)都标注 estimated 并提示"以你账户实际为准";
 * 给定参数后的**数学是精确的**。
 */

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function num(v: any, fallback = 0): number {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
const CALC_PROV = (note: string) => ({ source: 'real' as const, confidence: 1, note });
const ESTIMATE_PROV = (note: string) => ({ source: 'estimated' as const, confidence: 0.7, note });

/** 佣金率小表(与第一批一致,简化) */
const REF: Record<string, number> = {
  electronics: 0.08, computers: 0.08, camera: 0.08, grocery: 0.08, automotive: 0.12,
  clothing: 0.17, apparel: 0.17, jewelry: 0.2, watches: 0.16, default: 0.15,
};
function referralRate(category?: string): number {
  if (!category) return REF.default;
  const k = category.toLowerCase();
  for (const [n, r] of Object.entries(REF)) if (n !== 'default' && k.includes(n)) return r;
  return REF.default;
}

/** 正态分位 z 值(常用置信/功效档,取最近) */
function zConf(pct: number): number {
  if (pct >= 99) return 2.576;
  if (pct >= 97.5) return 2.241;
  if (pct >= 95) return 1.96;
  if (pct >= 90) return 1.645;
  return 1.281;
}
function zPower(pct: number): number {
  if (pct >= 95) return 1.645;
  if (pct >= 90) return 1.282;
  if (pct >= 80) return 0.842;
  return 0.524;
}

// ═════════════════════════════════════════════════════════════════
// 1) ab_test_planner —— A/B 测试样本量 + 所需天数(两比例检验)
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class AbTestPlannerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ab_test_planner',
    description:
      'A/B 测试样本量与时长规划(统计严谨,纯计算)。给基线转化率、想检测的相对提升(MDE)、每个版本的日流量,算出每版需要多少样本、要跑多少天才有统计显著(默认 95% 置信 / 80% 功效)。用于 Listing 主图/标题/价格的 Manage Your Experiments 实验设计。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low', cache: { ttlSeconds: 600 },
    input_schema: {
      type: 'object',
      properties: {
        baselineCvrPct: { type: 'number', description: '当前转化率 %（如 12 表示 12%）' },
        mdeRelativePct: { type: 'number', description: '想检测的**相对**提升 %（如 10 = 检测出 +10% 的 CVR 提升）' },
        dailySessionsPerVariant: { type: 'number', description: '每个版本每天的访客/session 数' },
        confidencePct: { type: 'number', description: '置信水平 %（默认 95）' },
        powerPct: { type: 'number', description: '统计功效 %（默认 80）' },
      },
      required: ['baselineCvrPct', 'mdeRelativePct', 'dailySessionsPerVariant'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const rawCvr = num(input.baselineCvrPct);
    const mde = num(input.mdeRelativePct) / 100;
    const daily = num(input.dailySessionsPerVariant);
    const conf = num(input.confidencePct, 95);
    const power = num(input.powerPct, 80);
    if (rawCvr <= 0 || mde <= 0 || daily <= 0) throw new Error('baselineCvrPct / mdeRelativePct / dailySessionsPerVariant 必须 > 0');
    const p1 = clamp(rawCvr / 100, 0.0001, 0.9999);

    const p2 = clamp(p1 * (1 + mde), 0.0001, 0.9999);
    if (p2 - p1 <= 0) throw new Error('基线转化率过高或 MDE 过小,样本量无法估计,请降低基线或加大 MDE。');
    const za = zConf(conf);
    const zb = zPower(power);
    const nPerVariant = Math.ceil(((za + zb) ** 2 * (p1 * (1 - p1) + p2 * (1 - p2))) / (p2 - p1) ** 2);
    const days = Math.ceil(nPerVariant / daily);

    return {
      output: {
        inputs: { baselineCvrPct: round2(p1 * 100), targetCvrPct: round2(p2 * 100), mdeRelativePct: round2(mde * 100), confidencePct: conf, powerPct: power },
        result: {
          samplePerVariant: nPerVariant,
          totalSampleBothVariants: nPerVariant * 2,
          daysToSignificance: days,
          weeksToSignificance: round2(days / 7),
          feasible: days <= 28,
          verdict: days <= 14 ? '可行,2 周内可出结论' : days <= 35 ? '偏慢,考虑加大流量或放宽 MDE' : '流量太低,检测这么小的提升不现实',
        },
        _note: '两比例检验经典样本量公式;Amazon Experiments 需要足够 session,低流量 listing 慎用小 MDE。',
      },
      creditsCharged: 2,
      provenance: CALC_PROV('两比例检验样本量为精确统计计算(基于你给的基线与 MDE)。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 2) ppc_dayparting_optimizer —— 分时段竞价倍数
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class PpcDaypartingOptimizerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'ppc_dayparting_optimizer',
    description:
      '广告分时段(dayparting)竞价优化(纯计算)。给每小时的 spend 与 sales,按各时段 ROAS 相对全天均值算出竞价倍数(高 ROAS 时段加价、低 ROAS 减价/暂停),输出 24 小时调价表 + 时段汇总。用于 Sponsored Products 的分时段出价规则。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        hourly: {
          type: 'array',
          description: '每小时数据数组: [{ hour:0-23, spend, sales }]',
          items: { type: 'object', properties: { hour: { type: 'number' }, spend: { type: 'number' }, sales: { type: 'number' } } },
        },
        maxIncreasePct: { type: 'number', description: '单时段最大加价 %（默认 50）' },
        maxDecreasePct: { type: 'number', description: '单时段最大减价 %（默认 50）' },
        pauseRoasFloor: { type: 'number', description: '低于此 ROAS 直接建议暂停(默认 = 保本 ROAS 未知时不暂停)' },
      },
      required: ['hourly'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const rows: any[] = Array.isArray(input.hourly) ? input.hourly : [];
    if (rows.length === 0) throw new Error('hourly 不能为空,需要每小时 spend/sales');
    const maxUp = 1 + num(input.maxIncreasePct, 50) / 100;
    const maxDown = 1 - num(input.maxDecreasePct, 50) / 100;
    const floor = input.pauseRoasFloor != null ? num(input.pauseRoasFloor) : null;

    const totalSpend = rows.reduce((s, r) => s + num(r.spend), 0);
    const totalSales = rows.reduce((s, r) => s + num(r.sales), 0);
    const baseRoas = totalSpend > 0 ? totalSales / totalSpend : 0;
    if (baseRoas <= 0) throw new Error('总 spend 或 sales 为 0,无法计算 ROAS 基线');

    const schedule = rows.map((r) => {
      const spend = num(r.spend);
      const roas = spend > 0 ? round2(num(r.sales) / spend) : 0;
      let mult = baseRoas > 0 ? roas / baseRoas : 1;
      mult = round2(clamp(mult, maxDown, maxUp));
      const pause = floor != null && spend > 0 && roas < floor;
      return {
        hour: num(r.hour),
        roas,
        bidMultiplier: pause ? 0 : mult,
        action: pause ? '暂停(ROAS 低于保本)' : mult > 1.1 ? `加价 +${round2((mult - 1) * 100)}%` : mult < 0.9 ? `减价 ${round2((1 - mult) * 100)}%` : '维持',
      };
    }).sort((a, b) => a.hour - b.hour);

    const best = [...schedule].sort((a, b) => b.roas - a.roas).slice(0, 3).map((s) => s.hour);
    const worst = [...schedule].sort((a, b) => a.roas - b.roas).slice(0, 3).map((s) => s.hour);

    return {
      output: {
        baselineRoas: round2(baseRoas),
        schedule,
        peakHours: best,
        weakHours: worst,
        _note: '倍数 = 该时段 ROAS / 全天均值 ROAS,夹在加/减价上限内。基于你给的历史数据,样本太少(<7 天)波动大。',
      },
      creditsCharged: 2,
      provenance: CALC_PROV('竞价倍数为基于你提供的分时段 ROAS 的精确计算。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 3) inventory_budget_allocator —— 受限补货预算的多 SKU 分配
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class InventoryBudgetAllocatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'inventory_budget_allocator',
    description:
      '受限补货预算的多 SKU 最优分配(纯计算)。给每个 SKU 的周销量/单位成本/单位毛利/现有库存,加一个总补货预算,按"利润速度(周销量×毛利)"优先级把钱分到最该补的 SKU,算出每个 SKU 的补货量、花费、能覆盖几周。用于现金有限时决定先补谁。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        skus: {
          type: 'array',
          description: '[{ sku, weeklyUnits, unitCost, unitMargin, currentStock }]',
          items: { type: 'object' },
        },
        budgetUsd: { type: 'number', description: '本轮总补货预算 (USD)' },
        coverWeeks: { type: 'number', description: '目标库存覆盖周数(默认 8)' },
        leadTimeWeeks: { type: 'number', description: '补货到货周期周数(默认 4)' },
      },
      required: ['skus', 'budgetUsd'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const skus: any[] = Array.isArray(input.skus) ? input.skus : [];
    if (!skus.length) throw new Error('skus 不能为空');
    let budget = num(input.budgetUsd);
    if (budget <= 0) throw new Error('budgetUsd 必须 > 0');
    const cover = num(input.coverWeeks, 8);
    const lead = num(input.leadTimeWeeks, 4);

    const enriched = skus.map((s) => {
      const weekly = num(s.weeklyUnits);
      const cost = num(s.unitCost);
      const margin = num(s.unitMargin);
      const stock = num(s.currentStock);
      const targetUnits = Math.max(0, Math.ceil(weekly * (cover + lead) - stock));
      const weeksOfCoverNow = weekly > 0 ? round2(stock / weekly) : 999;
      const profitVelocity = weekly * margin; // 优先级:每周能赚多少
      return { sku: s.sku ?? '(未命名)', weekly, cost, margin, stock, targetUnits, weeksOfCoverNow, profitVelocity };
    }).sort((a, b) => {
      // 先救快断货的(覆盖周数小),再按利润速度
      const aUrgent = a.weeksOfCoverNow < lead ? 1 : 0;
      const bUrgent = b.weeksOfCoverNow < lead ? 1 : 0;
      if (aUrgent !== bUrgent) return bUrgent - aUrgent;
      return b.profitVelocity - a.profitVelocity;
    });

    const allocations = enriched.map((e) => {
      const fullCost = e.targetUnits * e.cost;
      let unitsToOrder = e.targetUnits;
      let spend = fullCost;
      if (spend > budget) {
        unitsToOrder = e.cost > 0 ? Math.floor(budget / e.cost) : 0;
        spend = round2(unitsToOrder * e.cost);
      }
      budget = round2(budget - spend);
      return {
        sku: e.sku,
        weeksOfCoverNow: e.weeksOfCoverNow,
        recommendedUnits: unitsToOrder,
        spendUsd: round2(spend),
        fullyFunded: unitsToOrder >= e.targetUnits,
        unmetUnits: Math.max(0, e.targetUnits - unitsToOrder),
        priorityProfitPerWeek: round2(e.profitVelocity),
      };
    });

    return {
      output: {
        allocations,
        budgetUsedUsd: round2(num(input.budgetUsd) - budget),
        budgetLeftoverUsd: round2(budget),
        skusFullyFunded: allocations.filter((a) => a.fullyFunded).length,
        skusUnderfunded: allocations.filter((a) => !a.fullyFunded).length,
        _note: '优先级:先补覆盖周数 < 到货周期(快断货)的,再按利润速度(周销量×毛利)。贪心分配,精确到给定输入。',
      },
      creditsCharged: 2,
      provenance: CALC_PROV('补货量与花费为基于你输入的精确分配计算;销量/毛利需你填真实值。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 4) price_elasticity_simulator —— 价格弹性 × 利润最优定价
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class PriceElasticitySimulatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'price_elasticity_simulator',
    description:
      '价格弹性与利润最优定价模拟(纯计算)。给当前价/当前周销量/单位变动成本和一个价格弹性(或两组价-量点让它反推弹性),在价格区间上模拟销量与利润,找出利润最大化的价格。用于调价决策、避免拍脑袋降价冲量反而亏。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        currentPrice: { type: 'number', description: '当前售价 (USD)' },
        currentWeeklyUnits: { type: 'number', description: '当前周销量' },
        unitVariableCost: { type: 'number', description: '单位变动成本 (USD) = 采购+头程+佣金+FBA+广告等随量变化部分' },
        elasticity: { type: 'number', description: '价格弹性(负数,如 -1.5;不给则用两点反推)' },
        point2Price: { type: 'number', description: '历史第二个价格点(可选,与 point2Units 一起反推弹性)' },
        point2Units: { type: 'number', description: '历史第二个价格点的周销量(可选)' },
        minPricePct: { type: 'number', description: '模拟价格下限 = 当前价 × %（默认 70）' },
        maxPricePct: { type: 'number', description: '模拟价格上限 = 当前价 × %（默认 130）' },
      },
      required: ['currentPrice', 'currentWeeklyUnits', 'unitVariableCost'],
    },
    estimateCredits: () => 3,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const p0 = num(input.currentPrice);
    const q0 = num(input.currentWeeklyUnits);
    const vc = num(input.unitVariableCost);
    if (p0 <= 0 || q0 <= 0) throw new Error('currentPrice / currentWeeklyUnits 必须 > 0');

    let elasticity = input.elasticity != null ? num(input.elasticity) : NaN;
    let elasticitySource = '用户给定';
    if (!Number.isFinite(elasticity)) {
      const p2 = num(input.point2Price);
      const q2 = num(input.point2Units);
      if (p2 > 0 && q2 > 0 && p2 !== p0) {
        elasticity = (Math.log(q2) - Math.log(q0)) / (Math.log(p2) - Math.log(p0));
        elasticitySource = '由两组价-量点反推';
      } else {
        elasticity = -1.5;
        elasticitySource = '缺数据,采用行业经验默认 -1.5(请以实测为准)';
      }
    }

    const lo = p0 * num(input.minPricePct, 70) / 100;
    const hi = p0 * num(input.maxPricePct, 130) / 100;
    const steps = 13;
    const grid: any[] = [];
    let best = { price: p0, profit: -Infinity, units: 0 };
    for (let i = 0; i < steps; i++) {
      const price = round2(lo + ((hi - lo) * i) / (steps - 1));
      const units = q0 * (price / p0) ** elasticity;
      const profit = (price - vc) * units;
      const row = { price, estWeeklyUnits: round2(units), estWeeklyProfit: round2(profit), marginPerUnit: round2(price - vc) };
      grid.push(row);
      if (profit > best.profit) best = { price, profit, units };
    }

    const baseProfit = (p0 - vc) * q0;
    return {
      output: {
        elasticity: round2(elasticity), elasticitySource,
        current: { price: p0, weeklyUnits: q0, weeklyProfit: round2(baseProfit) },
        profitMaxPrice: best.price,
        profitMaxWeeklyProfit: round2(best.profit),
        upliftVsCurrentPct: Math.abs(baseProfit) < 1e-9 ? null : round2(((best.profit - baseProfit) / Math.abs(baseProfit)) * 100),
        grid,
        _note: '需求模型 Q = Q0·(P/P0)^弹性。弹性是经验值,务必用真实价-量历史校准;别只看利润忽略排名/BSR 的长期影响。',
      },
      creditsCharged: 3,
      provenance: elasticitySource.includes('默认') ? ESTIMATE_PROV('弹性用了行业默认值 -1.5,结果仅供方向性参考。') : CALC_PROV('给定弹性后的销量/利润模拟为精确计算。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 5) review_velocity_planner —— 冲到目标评分需要的评价节奏
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class ReviewVelocityPlannerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'review_velocity_planner',
    description:
      '评价节奏规划(纯计算)。给当前评分/评价数/目标评分/目标日期,算出还需要多少条好评、每周需要几条、折算需要多少订单(按评价率)。用于上架期/挽救低分期定评价 KPI。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        currentRating: { type: 'number', description: '当前平均星级(如 4.2)' },
        currentReviewCount: { type: 'number', description: '当前评价总数' },
        targetRating: { type: 'number', description: '目标平均星级(如 4.5)' },
        weeksToTarget: { type: 'number', description: '想在几周内达到' },
        newReviewAvgStar: { type: 'number', description: '新评价预期平均星级(默认 4.8)' },
        orderReviewRatePct: { type: 'number', description: '订单转化为评价的比例 %（默认 1.5%）' },
      },
      required: ['currentRating', 'currentReviewCount', 'targetRating', 'weeksToTarget'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const cur = num(input.currentRating);
    const count = num(input.currentReviewCount);
    const target = num(input.targetRating);
    const weeks = num(input.weeksToTarget);
    const s = num(input.newReviewAvgStar, 4.8);
    const rate = num(input.orderReviewRatePct, 1.5) / 100;
    if (weeks <= 0) throw new Error('weeksToTarget 必须 > 0');

    if (target <= cur) {
      return {
        output: { feasible: true, neededNewReviews: 0, note: '当前评分已达/超过目标,保持新评价不低于目标星级即可。' },
        creditsCharged: 2, provenance: CALC_PROV('代数求解。'),
      };
    }
    if (s <= target) {
      return {
        output: {
          feasible: false,
          reason: `新评价预期星级(${s}) ≤ 目标(${target}),无论多少条都拉不到目标。要么提升产品/物流让新评价更高,要么下调目标。`,
        },
        creditsCharged: 2, provenance: CALC_PROV('代数求解:新评价均值需高于目标才可能拉升。'),
      };
    }
    // (cur*count + s*X)/(count+X) = target → X = count*(target-cur)/(s-target)
    const X = Math.ceil((count * (target - cur)) / (s - target));
    const perWeek = Math.ceil(X / weeks);
    const ordersPerWeek = rate > 0 ? Math.ceil(perWeek / rate) : null;

    return {
      output: {
        neededNewReviews: X,
        reviewsPerWeek: perWeek,
        impliedOrdersPerWeek: ordersPerWeek,
        assumption: { newReviewAvgStar: s, orderReviewRatePct: round2(rate * 100) },
        feasibilityHint: perWeek <= 10 ? '节奏温和,正常运营可达' : perWeek <= 30 ? '需主动经营(Vine/包装卡/邮件跟进)' : '强度很高,考虑拉长周期或先修产品根因',
        _note: '评价率/新评价星级是假设值;Amazon 政策禁止操纵评价,这里只算"需要多少真实好评"。',
      },
      creditsCharged: 2,
      provenance: ESTIMATE_PROV('所需评价数为精确代数解;订单折算用了假设评价率,标 estimated。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 6) cashflow_runway_planner —— 现金转换周期 + 跑道
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class CashflowRunwayPlannerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'cashflow_runway_planner',
    description:
      '现金流跑道规划(纯计算)。给起始现金/月营收/毛利率/库存周转天数/Amazon 回款周期,算出现金转换周期(CCC)、被库存和在途回款占用的营运资金、可自由动用现金、最多能下多大一笔补货。亚马逊卖家最容易"账面赚钱却现金断裂",这工具提前预警。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        startingCashUsd: { type: 'number', description: '当前可动用现金 (USD)' },
        monthlyRevenueUsd: { type: 'number', description: '月营收 (USD)' },
        grossMarginPct: { type: 'number', description: '毛利率 %（扣除 COGS,不含运营/广告)' },
        inventoryDaysOnHand: { type: 'number', description: '库存周转天数(含在途到可售)' },
        payoutCycleDays: { type: 'number', description: 'Amazon 回款周期天数(默认 14)' },
        supplierTermsDays: { type: 'number', description: '供应商账期天数(默认 0 = 先款后货)' },
      },
      required: ['startingCashUsd', 'monthlyRevenueUsd', 'grossMarginPct', 'inventoryDaysOnHand'],
    },
    estimateCredits: () => 3,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const cash = num(input.startingCashUsd);
    const rev = num(input.monthlyRevenueUsd);
    const gm = num(input.grossMarginPct) / 100;
    const invDays = num(input.inventoryDaysOnHand);
    const payout = num(input.payoutCycleDays, 14);
    const terms = num(input.supplierTermsDays, 0);
    if (rev <= 0) throw new Error('monthlyRevenueUsd 必须 > 0');

    const dailyCogs = (rev * (1 - gm)) / 30;
    const dailyRev = rev / 30;
    const cashInInventory = round2(dailyCogs * invDays);
    const cashInPayout = round2(dailyRev * payout); // Amazon 暂扣的回款
    const supplierFloat = round2(dailyCogs * terms); // 供应商账期帮你垫的
    const workingCapitalTied = round2(cashInInventory + cashInPayout - supplierFloat);
    const ccc = round2(invDays + payout - terms);
    const freeCash = round2(cash - workingCapitalTied);
    const maxReorder = Math.max(0, freeCash); // 自由现金能下的补货上限(粗略)

    return {
      output: {
        cashConversionCycleDays: ccc,
        workingCapitalTiedUsd: workingCapitalTied,
        breakdown: { cashInInventory, cashInPayout, supplierFloatOffset: supplierFloat },
        freeCashUsd: freeCash,
        maxAffordableReorderUsd: round2(maxReorder),
        health: freeCash < 0 ? '⚠ 现金已被营运资金占满,过度杠杆,慎补货/慎扩张' : freeCash < dailyCogs * 14 ? '偏紧,留足 2 周缓冲再补货' : '健康,有扩张空间',
        _note: 'CCC = 库存天数 + 回款周期 − 供应商账期。缩短任一项都能释放现金。此为静态快照,未含季节性与广告烧钱。',
      },
      creditsCharged: 3,
      provenance: CALC_PROV('CCC 与营运资金占用为基于你输入的精确财务计算。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 7) tacos_target_planner —— TACOS 目标 → 广告预算与盈利
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class TacosTargetPlannerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'tacos_target_planner',
    description:
      'TACOS 目标规划(纯计算)。给总营收/广告销售额/广告花费/广告前毛利率和一个目标 TACOS,算出当前 TACOS、要达标该把广告花费调到多少、达标后的整体净利率,以及自然占比(flywheel 健康度)。用于把"广告 ACOS"上升到"整体 TACOS"做经营决策。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low', cache: { ttlSeconds: 600 },
    input_schema: {
      type: 'object',
      properties: {
        totalRevenueUsd: { type: 'number', description: '总营收 (USD,自然+广告)' },
        adSalesUsd: { type: 'number', description: '广告带来的销售额 (USD)' },
        adSpendUsd: { type: 'number', description: '广告花费 (USD)' },
        grossMarginBeforeAdPct: { type: 'number', description: '广告前毛利率 %（扣 COGS/佣金/FBA 后、扣广告前)' },
        targetTacosPct: { type: 'number', description: '目标 TACOS %（可选,用于反推目标广告预算)' },
      },
      required: ['totalRevenueUsd', 'adSpendUsd', 'grossMarginBeforeAdPct'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const total = num(input.totalRevenueUsd);
    const adSales = num(input.adSalesUsd);
    const adSpend = num(input.adSpendUsd);
    const gm = num(input.grossMarginBeforeAdPct);
    if (total <= 0) throw new Error('totalRevenueUsd 必须 > 0');

    const tacos = round2((adSpend / total) * 100);
    const acos = adSales > 0 ? round2((adSpend / adSales) * 100) : null;
    const organicSales = round2(total - adSales);
    const organicSharePct = round2((organicSales / total) * 100);
    const netMarginNow = round2(gm - tacos);

    let targetBlock: any = null;
    if (input.targetTacosPct != null) {
      const targetTacos = num(input.targetTacosPct);
      const targetAdSpend = round2((targetTacos / 100) * total);
      targetBlock = {
        targetTacosPct: targetTacos,
        targetAdSpendUsd: targetAdSpend,
        adSpendDeltaUsd: round2(targetAdSpend - adSpend),
        netMarginAtTargetPct: round2(gm - targetTacos),
        action: targetAdSpend > adSpend ? '可加投放(当前低于目标 TACOS,有放大空间)' : '需收缩投放/优化(当前 TACOS 超目标,吃利润)',
      };
    }

    return {
      output: {
        currentTacosPct: tacos,
        adAcosPct: acos,
        organicSalesUsd: organicSales,
        organicSharePct,
        netMarginAfterAdPct: netMarginNow,
        flywheelHealth: organicSharePct >= 60 ? '健康:自然占比高,广告是放大器' : organicSharePct >= 40 ? '一般:对广告依赖中等' : '⚠ 危险:营收高度依赖广告,广告一停就塌',
        target: targetBlock,
        _note: 'TACOS=广告花费/总营收。净利率(广告后)= 广告前毛利率 − TACOS。自然占比低说明 flywheel 没转起来。',
      },
      creditsCharged: 2,
      provenance: CALC_PROV('TACOS/净利率/自然占比为基于你输入的精确计算。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 8) keyword_priority_matrix —— 关键词优先级四象限
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class KeywordPriorityMatrixTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'keyword_priority_matrix',
    description:
      '关键词优先级矩阵(纯计算)。给一批关键词的搜索量/相关度/当前排名/竞争度,算出机会分并分四象限:速赢(高机会低竞争该抢)/ 投入(高机会高竞争要砸资源)/ 防守(已排名好要守)/ 放弃(低机会)。用于把几百个词收敛成"先打哪几个"。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array',
          description: '[{ keyword, searchVolume, relevancePct(0-100), currentRank(可选,1=最好), competitionPct(0-100,可选) }]',
          items: { type: 'object' },
        },
      },
      required: ['keywords'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const kws: any[] = Array.isArray(input.keywords) ? input.keywords : [];
    if (!kws.length) throw new Error('keywords 不能为空');
    const maxVol = Math.max(...kws.map((k) => num(k.searchVolume)), 1);

    const scored = kws.map((k) => {
      const vol = num(k.searchVolume);
      const rel = clamp(num(k.relevancePct, 70), 0, 100) / 100;
      const comp = clamp(num(k.competitionPct, 50), 0, 100) / 100;
      const rank = k.currentRank != null ? num(k.currentRank) : null;
      const volNorm = vol / maxVol; // 0..1
      // 机会分 = 搜索量(对数压缩) × 相关度 × (1 - 竞争/2)
      const opportunity = round2((Math.log10(vol + 1) / Math.log10(maxVol + 1)) * rel * (1 - comp / 2) * 100);
      const rankedWell = rank != null && rank <= 20;
      const highOpp = opportunity >= 50;
      let quadrant: string;
      if (highOpp && rankedWell) quadrant = '防守(已排名好)';
      else if (highOpp && comp >= 0.6) quadrant = '投入(高机会高竞争)';
      else if (highOpp) quadrant = '速赢(高机会低竞争)';
      else quadrant = '放弃/观察(低机会)';
      return {
        keyword: k.keyword ?? '(未命名)',
        searchVolume: vol,
        relevancePct: round2(rel * 100),
        competitionPct: round2(comp * 100),
        currentRank: rank,
        opportunityScore: opportunity,
        quadrant,
      };
    }).sort((a, b) => b.opportunityScore - a.opportunityScore);

    const counts = scored.reduce((m: Record<string, number>, s) => { m[s.quadrant] = (m[s.quadrant] ?? 0) + 1; return m; }, {});
    return {
      output: {
        ranked: scored,
        quadrantCounts: counts,
        topPicks: scored.filter((s) => s.quadrant.startsWith('速赢')).slice(0, 10).map((s) => s.keyword),
        _note: '机会分 = log(搜索量)归一 × 相关度 × (1−竞争/2)。相关度/竞争未给时用默认值(70/50),建议填真实值。',
      },
      creditsCharged: 2,
      provenance: ESTIMATE_PROV('机会分为确定性公式;缺失的相关度/竞争用了默认值,标 estimated。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 9) profit_first_repricer —— 利润优先的价格地板与建议价
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class ProfitFirstRepricerTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'profit_first_repricer',
    description:
      '利润优先重定价护栏(纯计算)。给成本结构和最低可接受净利率,算出"价格地板"(再低就破你的利润底线)、以及在不破地板的前提下贴着竞品的建议价。用于跟价/降价时不无脑跟到亏本。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low', cache: { ttlSeconds: 600 },
    input_schema: {
      type: 'object',
      properties: {
        unitCost: { type: 'number', description: '采购成本 (USD)' },
        freightPerUnit: { type: 'number', description: '单件头程 (USD,可选)' },
        fbaFee: { type: 'number', description: 'FBA 配送费 (USD)' },
        category: { type: 'string', description: '品类(用于佣金率)' },
        targetMinMarginPct: { type: 'number', description: '最低可接受净利率 %（如 10)' },
        competitorPrice: { type: 'number', description: '竞品价格 (USD,可选,用于建议贴身价)' },
      },
      required: ['unitCost', 'fbaFee', 'targetMinMarginPct'],
    },
    estimateCredits: () => 2,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const cost = num(input.unitCost);
    const freight = num(input.freightPerUnit);
    const fba = num(input.fbaFee);
    const ref = referralRate(input.category);
    const targetMargin = num(input.targetMinMarginPct) / 100;
    if (1 - ref - targetMargin <= 0) throw new Error('佣金率 + 目标净利率 ≥ 100%,该品类无法达到此净利率');

    // price - (cost+freight+fba+price*ref) = price*targetMargin
    // price*(1 - ref - targetMargin) = cost+freight+fba
    const fixed = cost + freight + fba;
    const priceFloor = round2(fixed / (1 - ref - targetMargin));
    const comp = input.competitorPrice != null ? num(input.competitorPrice) : null;

    let suggested = priceFloor;
    let canMatch = true;
    if (comp != null) {
      const undercut = round2(comp - 0.01);
      if (undercut >= priceFloor) suggested = undercut;
      else { suggested = priceFloor; canMatch = false; }
    }
    const marginAt = (price: number) => round2(((price - (fixed + price * ref)) / price) * 100);

    return {
      output: {
        priceFloorUsd: priceFloor,
        referralRatePct: round2(ref * 100),
        marginAtFloorPct: round2(targetMargin * 100),
        competitor: comp != null ? {
          competitorPrice: comp,
          canUndercutProfitably: canMatch,
          suggestedPriceUsd: suggested,
          marginAtSuggestedPct: marginAt(suggested),
          advice: canMatch ? '可贴着竞品下方报价且仍达标' : `竞品价(${comp})已低于你的价格地板(${priceFloor}),跟价会破净利底线 — 守住地板,改打差异化别打价格战`,
        } : null,
        _note: '价格地板 = 固定成本 /(1 − 佣金率 − 目标净利率)。佣金率为标准估算,以实际为准。',
      },
      creditsCharged: 2,
      provenance: ESTIMATE_PROV('价格地板为精确计算;佣金率用标准费率表,标 estimated。'),
    };
  }
}

// ═════════════════════════════════════════════════════════════════
// 10) launch_runway_simulator —— 新品冲榜投入与回本模拟
// ═════════════════════════════════════════════════════════════════
@Injectable()
export class LaunchRunwaySimulatorTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'launch_runway_simulator',
    description:
      '新品冲榜投入与回本模拟(纯计算)。给冲榜要维持的日销、冲榜天数、售价/单位成本、广告 ACOS、每天送测/赔本单数,算出冲榜总投入(广告+赔本)、预计积累评价数、以及上量后多久回本。用于上架前算清楚"这波冲榜要烧多少、几周回得来"。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        unitsPerDayToHoldRank: { type: 'number', description: '维持目标排名所需日销量' },
        launchDays: { type: 'number', description: '冲榜投入期天数(如 21)' },
        sellPrice: { type: 'number', description: '售价 (USD)' },
        unitCostAllIn: { type: 'number', description: '单位总成本 (USD,含采购+头程+佣金+FBA,不含广告)' },
        acosPct: { type: 'number', description: '冲榜期广告 ACOS %（如 70)' },
        giveawayUnitsPerDay: { type: 'number', description: '每天赔本/送测单数(coupon 深折或测评,可选)' },
        steadyStateAcosPct: { type: 'number', description: '冲榜后稳态 ACOS %（默认 25,用于回本测算)' },
        reviewRatePct: { type: 'number', description: '订单转评价率 %（默认 1.5)' },
      },
      required: ['unitsPerDayToHoldRank', 'launchDays', 'sellPrice', 'unitCostAllIn', 'acosPct'],
    },
    estimateCredits: () => 3,
  };

  async execute(input: any): Promise<MCPToolResult> {
    const upd = num(input.unitsPerDayToHoldRank);
    const days = num(input.launchDays);
    const price = num(input.sellPrice);
    const cost = num(input.unitCostAllIn);
    const acos = num(input.acosPct) / 100;
    const giveaway = num(input.giveawayUnitsPerDay);
    const ssAcos = num(input.steadyStateAcosPct, 25) / 100;
    const reviewRate = num(input.reviewRatePct, 1.5) / 100;
    if (upd <= 0 || days <= 0 || price <= 0) throw new Error('日销量/天数/售价 必须 > 0');

    const totalUnits = Math.round(upd * days);
    const launchRevenue = round2(totalUnits * price);
    const adSpend = round2(launchRevenue * acos);
    const grossPerUnit = price - cost; // 广告前单件毛利
    const giveawayUnitsTotal = Math.round(giveaway * days);
    const giveawayCost = round2(giveawayUnitsTotal * Math.max(0, cost)); // 送测≈成本损失(粗略)
    // 冲榜期净现金:卖货毛利 − 广告 − 赔本
    const launchGross = round2(totalUnits * grossPerUnit);
    const launchNet = round2(launchGross - adSpend - giveawayCost);
    const totalLaunchBurn = round2(Math.max(0, -launchNet)); // 冲榜净亏 = 需要的"冲榜预算"
    const estReviews = Math.round(totalUnits * reviewRate);

    // 上量后稳态单件净利(广告后)
    const steadyNetPerUnit = round2(grossPerUnit - price * ssAcos);
    const weeklyUnitsSteady = upd * 7; // 假设上量后维持同等日销
    const weeklyProfitSteady = round2(steadyNetPerUnit * weeklyUnitsSteady);
    const weeksToRecover = weeklyProfitSteady > 0 ? Math.ceil(totalLaunchBurn / weeklyProfitSteady) : null;

    return {
      output: {
        launch: {
          totalUnits, launchRevenueUsd: launchRevenue,
          adSpendUsd: adSpend, giveawayCostUsd: giveawayCost,
          launchNetCashUsd: launchNet,
          launchBudgetNeededUsd: totalLaunchBurn,
          estAccumulatedReviews: estReviews,
        },
        recovery: {
          steadyStateNetPerUnitUsd: steadyNetPerUnit,
          weeklyProfitSteadyUsd: weeklyProfitSteady,
          weeksToRecoverLaunchCost: weeksToRecover,
          verdict: steadyNetPerUnit <= 0 ? '⚠ 稳态单件不赚钱,冲榜回不了本,先修利润结构' : weeksToRecover != null && weeksToRecover <= 12 ? '健康:约一季度内回本' : '偏慢:回本期长,确认排名能撑住',
        },
        _note: '冲榜净现金 = 卖货毛利 − 广告 − 赔本送测。回本期假设上量后维持同等日销、稳态 ACOS。评价率/送测成本为估算。',
      },
      creditsCharged: 3,
      provenance: ESTIMATE_PROV('冲榜投入/回本为精确计算;评价率与送测成本用了假设值,标 estimated。'),
    };
  }
}

/** 便于在 MCPModule 里批量注册。 */
export const ECOMMERCE_PRO_TOOLS_3 = [
  AbTestPlannerTool,
  PpcDaypartingOptimizerTool,
  InventoryBudgetAllocatorTool,
  PriceElasticitySimulatorTool,
  ReviewVelocityPlannerTool,
  CashflowRunwayPlannerTool,
  TacosTargetPlannerTool,
  KeywordPriorityMatrixTool,
  ProfitFirstRepricerTool,
  LaunchRunwaySimulatorTool,
] as const;
