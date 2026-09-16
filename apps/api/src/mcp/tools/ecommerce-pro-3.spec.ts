import { describe, it, expect } from 'vitest';
import {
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
} from './ecommerce-pro-3';

/**
 * 第三批进阶工具全部是确定性计算,逐个锁死核心数学 + 边界。
 */

describe('ab_test_planner', () => {
  it('两比例样本量 + 天数关系', async () => {
    const o: any = (await new AbTestPlannerTool().execute({
      baselineCvrPct: 10, mdeRelativePct: 20, dailySessionsPerVariant: 500,
    })).output;
    expect(o.result.samplePerVariant).toBeGreaterThan(3000);
    expect(o.result.samplePerVariant).toBeLessThan(5000);
    expect(o.result.totalSampleBothVariants).toBe(o.result.samplePerVariant * 2);
    expect(o.result.daysToSignificance).toBe(Math.ceil(o.result.samplePerVariant / 500));
  });
  it('拒绝非法输入', async () => {
    await expect(new AbTestPlannerTool().execute({ baselineCvrPct: 0, mdeRelativePct: 10, dailySessionsPerVariant: 100 })).rejects.toThrow();
  });
});

describe('ppc_dayparting_optimizer', () => {
  it('按 ROAS/均值算倍数并夹在上下限', async () => {
    const o: any = (await new PpcDaypartingOptimizerTool().execute({
      hourly: [{ hour: 10, spend: 100, sales: 400 }, { hour: 2, spend: 100, sales: 100 }],
    })).output;
    expect(o.baselineRoas).toBe(2.5);
    const h10 = o.schedule.find((s: any) => s.hour === 10);
    const h2 = o.schedule.find((s: any) => s.hour === 2);
    expect(h10.bidMultiplier).toBe(1.5); // 4/2.5=1.6 → 夹到 +50%
    expect(h2.bidMultiplier).toBe(0.5);  // 1/2.5=0.4 → 夹到 -50%
    expect(o.peakHours[0]).toBe(10);
  });
});

describe('inventory_budget_allocator', () => {
  it('优先级 + 受限预算贪心分配', async () => {
    const o: any = (await new InventoryBudgetAllocatorTool().execute({
      skus: [
        { sku: 'A', weeklyUnits: 50, unitCost: 5, unitMargin: 8, currentStock: 0 },
        { sku: 'B', weeklyUnits: 10, unitCost: 5, unitMargin: 8, currentStock: 0 },
      ],
      budgetUsd: 1000, coverWeeks: 8, leadTimeWeeks: 4,
    })).output;
    expect(o.allocations[0].sku).toBe('A'); // 利润速度高优先
    expect(o.allocations[0].recommendedUnits).toBe(200); // floor(1000/5)
    expect(o.allocations[0].spendUsd).toBe(1000);
    expect(o.allocations[1].recommendedUnits).toBe(0);
    expect(o.budgetLeftoverUsd).toBe(0);
  });
});

describe('price_elasticity_simulator', () => {
  it('给定弹性找利润最优价', async () => {
    const o: any = (await new PriceElasticitySimulatorTool().execute({
      currentPrice: 20, currentWeeklyUnits: 100, unitVariableCost: 12, elasticity: -2,
    })).output;
    // profit(P) ∝ (P-12)/P² 在 P=24 取极大,落在 [14,26] 网格上
    expect(o.profitMaxPrice).toBe(24);
    expect(o.elasticity).toBe(-2);
  });
  it('两点反推弹性', async () => {
    const o: any = (await new PriceElasticitySimulatorTool().execute({
      currentPrice: 20, currentWeeklyUnits: 100, unitVariableCost: 10,
      point2Price: 10, point2Units: 400,
    })).output;
    // ln(400/100)/ln(10/20) = ln4/ln0.5 = 1.386/-0.693 = -2
    expect(o.elasticity).toBe(-2);
    expect(o.elasticitySource).toContain('反推');
  });
});

describe('review_velocity_planner', () => {
  it('算所需好评与每周节奏', async () => {
    const o: any = (await new ReviewVelocityPlannerTool().execute({
      currentRating: 4.0, currentReviewCount: 100, targetRating: 4.3, weeksToTarget: 10,
    })).output;
    expect(o.neededNewReviews).toBe(60); // 100*(0.3)/(0.5)
    expect(o.reviewsPerWeek).toBe(6);
    expect(o.impliedOrdersPerWeek).toBe(400); // 6 / 1.5%
  });
  it('新评价均值低于目标 = 不可行', async () => {
    const o: any = (await new ReviewVelocityPlannerTool().execute({
      currentRating: 4.0, currentReviewCount: 100, targetRating: 4.9, weeksToTarget: 10, newReviewAvgStar: 4.8,
    })).output;
    expect(o.feasible).toBe(false);
  });
});

describe('cashflow_runway_planner', () => {
  it('CCC + 营运资金占用 + 自由现金', async () => {
    const o: any = (await new CashflowRunwayPlannerTool().execute({
      startingCashUsd: 50000, monthlyRevenueUsd: 60000, grossMarginPct: 40,
      inventoryDaysOnHand: 60, payoutCycleDays: 14, supplierTermsDays: 0,
    })).output;
    expect(o.cashConversionCycleDays).toBe(74);
    expect(o.workingCapitalTiedUsd).toBe(100000); // 72000 + 28000
    expect(o.freeCashUsd).toBe(-50000);
    expect(o.maxAffordableReorderUsd).toBe(0);
  });
});

describe('tacos_target_planner', () => {
  it('TACOS / 自然占比 / 目标广告预算', async () => {
    const o: any = (await new TacosTargetPlannerTool().execute({
      totalRevenueUsd: 100000, adSalesUsd: 30000, adSpendUsd: 12000,
      grossMarginBeforeAdPct: 35, targetTacosPct: 10,
    })).output;
    expect(o.currentTacosPct).toBe(12);
    expect(o.adAcosPct).toBe(40);
    expect(o.organicSharePct).toBe(70);
    expect(o.netMarginAfterAdPct).toBe(23);
    expect(o.target.targetAdSpendUsd).toBe(10000);
    expect(o.target.adSpendDeltaUsd).toBe(-2000);
  });
});

describe('keyword_priority_matrix', () => {
  it('机会分排序 + 四象限', async () => {
    const o: any = (await new KeywordPriorityMatrixTool().execute({
      keywords: [
        { keyword: 'a', searchVolume: 10000, relevancePct: 90, competitionPct: 30 },
        { keyword: 'b', searchVolume: 100, relevancePct: 50, competitionPct: 80 },
      ],
    })).output;
    expect(o.ranked[0].keyword).toBe('a');
    expect(o.ranked[0].quadrant).toContain('速赢');
    expect(o.topPicks).toContain('a');
    expect(o.ranked[1].opportunityScore).toBeLessThan(o.ranked[0].opportunityScore);
  });
});

describe('profit_first_repricer', () => {
  it('价格地板 + 可否贴竞品', async () => {
    const o: any = (await new ProfitFirstRepricerTool().execute({
      unitCost: 8, freightPerUnit: 1, fbaFee: 3.39, category: 'home', targetMinMarginPct: 10, competitorPrice: 18,
    })).output;
    expect(o.priceFloorUsd).toBe(16.52); // 12.39 / 0.75
    expect(o.competitor.canUndercutProfitably).toBe(true);
    expect(o.competitor.suggestedPriceUsd).toBe(17.99);
  });
  it('竞品价低于地板 = 不跟价', async () => {
    const o: any = (await new ProfitFirstRepricerTool().execute({
      unitCost: 8, freightPerUnit: 1, fbaFee: 3.39, category: 'home', targetMinMarginPct: 10, competitorPrice: 15,
    })).output;
    expect(o.competitor.canUndercutProfitably).toBe(false);
    expect(o.competitor.suggestedPriceUsd).toBe(16.52); // 守地板
  });
});

describe('launch_runway_simulator', () => {
  it('冲榜投入 + 回本周数', async () => {
    const o: any = (await new LaunchRunwaySimulatorTool().execute({
      unitsPerDayToHoldRank: 10, launchDays: 20, sellPrice: 25, unitCostAllIn: 15, acosPct: 70,
    })).output;
    expect(o.launch.totalUnits).toBe(200);
    expect(o.launch.adSpendUsd).toBe(3500); // 5000*0.7
    expect(o.launch.launchBudgetNeededUsd).toBe(1500); // 净亏 = 2000 - 3500
    expect(o.recovery.steadyStateNetPerUnitUsd).toBe(3.75); // 10 - 25*0.25
    expect(o.recovery.weeksToRecoverLaunchCost).toBe(6); // ceil(1500 / (3.75*70))
  });
});
