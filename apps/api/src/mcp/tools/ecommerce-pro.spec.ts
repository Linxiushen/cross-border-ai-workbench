import { describe, it, expect } from 'vitest';
import {
  FbaProfitCalculatorTool,
  BreakevenAcosTool,
  InventoryReorderTool,
  PricingStrategyTool,
  ListingQualityAuditTool,
  KeywordCoverageAuditTool,
} from './ecommerce-pro';

/**
 * The pure-calculation e-commerce tools are deterministic (no LLM / no network),
 * so we lock down their math exactly. (The LLM/web tools are covered by their
 * service-level mocks elsewhere.)
 */

describe('fba_profit_calculator — exact math', () => {
  it('computes referral/FBA/net/margin/ROI/breakevenACOS for a known case', async () => {
    const t = new FbaProfitCalculatorTool();
    const r = await t.execute({
      sellPrice: 29.99, productCost: 8, freightPerUnit: 1.5, weightOz: 12,
      category: 'home & kitchen', adCostPerUnit: 3,
    });
    const o = r.output as any;
    expect(o.fees.referralFee).toBe(4.5); // 29.99 * 15% = 4.4985 → round 4.5
    expect(o.fees.fbaFulfillmentFee).toBe(3.39); // 12oz tier
    expect(o.result.netProfit).toBe(9.6); // 29.99 - (8+1.5+4.5+3.39+3) = 9.6
    expect(o.result.netMarginPct).toBe(32.01);
    expect(o.result.roiPct).toBe(101.05); // 9.6 / 9.5
    expect(o.result.breakevenAcosPct).toBe(42.01);
    expect(o.result.verdict).toBe('健康');
  });

  it('flags a loss when costs exceed price', async () => {
    const t = new FbaProfitCalculatorTool();
    const o = (await t.execute({ sellPrice: 10, productCost: 9, weightOz: 20, adCostPerUnit: 2 })).output as any;
    expect(o.result.netProfit).toBeLessThan(0);
    expect(o.result.verdict).toBe('亏损');
  });

  it('rejects non-positive price', async () => {
    await expect(new FbaProfitCalculatorTool().execute({ sellPrice: 0, productCost: 5 })).rejects.toThrow();
  });
});

describe('breakeven_acos — exact', () => {
  it('breakeven = grossProfitBeforeAd / price', async () => {
    const o = (await new BreakevenAcosTool().execute({ sellPrice: 29.99, grossProfitBeforeAd: 12.6 })).output as any;
    expect(o.breakevenAcosPct).toBe(42.01);
    expect(o.targetAcosPct).toBeNull();
  });
  it('target ACOS accounts for desired margin', async () => {
    const o = (await new BreakevenAcosTool().execute({ sellPrice: 100, grossProfitBeforeAd: 40, targetNetMarginPct: 10 })).output as any;
    expect(o.breakevenAcosPct).toBe(40);
    expect(o.targetAcosPct).toBe(30); // (40 - 10) / 100
  });
});

describe('inventory_reorder_point — exact', () => {
  it('ROP = dps*(lead+safety), reorderQty = dps*(cover+lead)', async () => {
    const o = (await new InventoryReorderTool().execute({ avgDailySales: 10, leadTimeDays: 30, safetyStockDays: 14, coverDays: 60 })).output as any;
    expect(o.reorderPoint).toBe(440); // 10*(30+14)
    expect(o.suggestedReorderQty).toBe(900); // 10*(60+30)
  });
  it('flags reorder-now when current stock <= ROP', async () => {
    const o = (await new InventoryReorderTool().execute({ avgDailySales: 5, leadTimeDays: 20, currentStock: 50 })).output as any;
    expect(o.shouldReorderNow).toBe(true); // ROP=5*(20+14)=170, 50<=170
  });
});

describe('pricing_strategy — exact', () => {
  it('targetPrice = landed / (1 - margin)', async () => {
    const o = (await new PricingStrategyTool().execute({ landedCost: 15, targetNetMarginPct: 25 })).output as any;
    expect(o.breakevenPrice).toBe(15);
    expect(o.targetPrice).toBe(20); // 15 / 0.75
  });
  it('positions vs competitor median', async () => {
    const o = (await new PricingStrategyTool().execute({ landedCost: 15, targetNetMarginPct: 25, competitorPrices: [25, 30, 35] })).output as any;
    expect(o.positioning).toContain('低于竞品中位'); // target 20 < median 30
  });
});

describe('listing_quality_audit — rubric', () => {
  it('penalises short title / too few bullets / few images', async () => {
    const o = (await new ListingQualityAuditTool().execute({ title: 'short', bullets: ['a'], imageCount: 1 })).output as any;
    expect(o.score).toBeLessThan(70);
    expect(o.issues.length).toBeGreaterThan(1);
  });
  it('reports keyword coverage gaps', async () => {
    const o = (await new ListingQualityAuditTool().execute({
      title: 'Cork Yoga Mat Non Slip Eco Friendly Exercise Fitness Mat with Carrying Strap for Home Gym Pilates',
      bullets: ['x'.repeat(100), 'y'.repeat(100), 'z'.repeat(100), 'a'.repeat(100), 'b'.repeat(100)],
      description: 'd'.repeat(300), imageCount: 7, keywords: ['cork', 'travel'],
    })).output as any;
    expect(o.keywordCoverage.missing).toContain('travel');
    expect(o.keywordCoverage.covered).toContain('cork');
  });
});

describe('keyword_coverage_audit — text analysis', () => {
  it('counts occurrences, coverage, stuffing', async () => {
    const o = (await new KeywordCoverageAuditTool().execute({
      text: 'yoga mat cork yoga mat eco yoga mat travel yoga mat',
      keywords: ['yoga mat', 'cork', 'rubber'],
    })).output as any;
    const yoga = o.perKeyword.find((p: any) => p.keyword === 'yoga mat');
    expect(yoga.count).toBe(4);
    expect(yoga.stuffed).toBe(true); // >=4
    expect(o.missing).toContain('rubber');
  });
});
