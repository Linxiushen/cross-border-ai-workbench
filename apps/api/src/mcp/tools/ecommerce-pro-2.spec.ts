import { describe, it, expect } from 'vitest';
import {
  PpcBidCalculatorTool, TacosAnalyzerTool, BreakevenUnitsTool, CouponPromoRoiTool, FbaStorageFeeTool,
  ProfitWaterfallTool, DimWeightCalculatorTool, RoiPaybackTool, BundlePricingTool, BackendSearchTermsTool,
  RestrictedWordsCheckerTool, TitleBuilderTool,
} from './ecommerce-pro-2';

/** Deterministic calc/rule tools — exact-math lock-down (no LLM/network). */

it('ppc_bid_calculator: maxCPC = acos × aov × cvr', async () => {
  const o = (await new PpcBidCalculatorTool().execute({ targetAcosPct: 30, aov: 25, cvrPct: 10 })).output as any;
  expect(o.maxCpc).toBe(0.75); // 0.30 * 25 * 0.10
});

it('tacos_analyzer: TACOS + ACOS + organic share', async () => {
  const o = (await new TacosAnalyzerTool().execute({ adSpend: 100, totalSales: 1000, adSales: 400 })).output as any;
  expect(o.tacosPct).toBe(10);
  expect(o.acosPct).toBe(25);
  expect(o.organicSales).toBe(600);
  expect(o.organicSharePct).toBe(60);
});

it('breakeven_units: fixed / unit margin', async () => {
  const o = (await new BreakevenUnitsTool().execute({ fixedCosts: 1000, sellPrice: 30, variableCostPerUnit: 20 })).output as any;
  expect(o.unitContributionMargin).toBe(10);
  expect(o.breakevenUnits).toBe(100);
  expect(o.breakevenRevenue).toBe(3000);
});

it('coupon_promo_roi: discount impact + uplift needed', async () => {
  const o = (await new CouponPromoRoiTool().execute({ sellPrice: 30, currentUnitProfit: 9, discountPct: 20 })).output as any;
  expect(o.discountAmount).toBe(6);
  expect(o.newUnitProfit).toBe(3);
  expect(o.breakevenVolumeUpliftPct).toBe(200); // 9/3 - 1
});

it('fba_storage_fee_estimator: volume × units × rate', async () => {
  const off = (await new FbaStorageFeeTool().execute({ volumeCubicFeet: 0.5, units: 100 })).output as any;
  expect(off.monthlyStorageFee).toBe(43.5); // 50 * 0.87
  const peak = (await new FbaStorageFeeTool().execute({ volumeCubicFeet: 0.5, units: 100, peakSeason: true })).output as any;
  expect(peak.monthlyStorageFee).toBe(120); // 50 * 2.40
});

it('profit_margin_waterfall: cumulative net + margin', async () => {
  const o = (await new ProfitWaterfallTool().execute({ sellPrice: 30, cogs: 8, fbaFee: 4, referralFee: 4.5 })).output as any;
  expect(o.netProfit).toBe(13.5);
  expect(o.netMarginPct).toBe(45);
  expect(o.biggestCost).toBe('COGS 采购');
});

it('dimensional_weight_calculator: dim vs actual', async () => {
  const o = (await new DimWeightCalculatorTool().execute({ lengthIn: 10, widthIn: 10, heightIn: 10, actualWeightLb: 5 })).output as any;
  expect(o.dimWeightLb).toBe(7.19); // 1000/139
  expect(o.billableWeightLb).toBe(7.19);
});

it('roi_payback_calculator: payback units/days', async () => {
  const o = (await new RoiPaybackTool().execute({ totalInvestment: 5000, unitProfit: 10, avgDailySales: 20 })).output as any;
  expect(o.paybackUnits).toBe(500);
  expect(o.paybackDays).toBe(25);
});

it('bundle_pricing_calculator: bundle price + per-unit', async () => {
  const o = (await new BundlePricingTool().execute({ unitCost: 5, packQty: 3, targetMarginPct: 25, singleUnitPrice: 10 })).output as any;
  expect(o.bundlePrice).toBe(20); // 15 / 0.75
  expect(o.perUnitInBundle).toBe(6.67);
  expect(o.savingsVsSinglePct).toBeGreaterThan(0);
});

it('backend_search_terms_optimizer: dedup + remove frontend words + byte count', async () => {
  const o = (await new BackendSearchTermsTool().execute({
    searchTerms: 'cork yoga mat cork eco travel travel', titleAndBullets: 'Cork Yoga Mat',
  })).output as any;
  expect(o.optimizedSearchTerms).not.toContain('cork'); // already in title
  expect(o.optimizedSearchTerms).toContain('eco');
  expect(o.removedDuplicates).toContain('travel');
  expect(o.byteCount).toBeLessThanOrEqual(250);
});

it('restricted_words_checker: flags high-risk claims', async () => {
  const o = (await new RestrictedWordsCheckerTool().execute({ text: 'The BEST mat, 100% guaranteed to cure back pain' })).output as any;
  expect(o.flagged).toBe(true);
  expect(o.count).toBeGreaterThanOrEqual(2); // best + 100%/guaranteed + cure
});

it('title_builder: assembles + length check', async () => {
  const o = (await new TitleBuilderTool().execute({ brand: 'Yoloha', coreKeyword: 'Cork Yoga Mat', features: ['Non Slip', 'Eco Friendly', '6mm Thick'] })).output as any;
  expect(o.title).toContain('Yoloha');
  expect(o.title).toContain('Cork Yoga Mat');
  expect(o.length).toBeLessThanOrEqual(200);
});
