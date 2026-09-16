import { describe, it, expect } from 'vitest';
import { DRESSER_SCHEMA } from './tag-schemas';
import {
  AnalyzableRecord,
  collectMonths,
  computeCompetitors,
  computeMarketShareTrend,
  computeMonthlyTrend,
  computeQuarterly,
  quarterOf,
} from './category-research.analytics';

// 已知数据 → 手算期望值,锁死聚合数学。
const recs: AnalyzableRecord[] = [
  {
    asin: 'A1', brand: 'Acme', isNew: true,
    tags: { material: 'Solid Wood', style: 'Modern', color: 'White', drawerLayout: '2+3' },
    monthly: { '2024-01': { units: 10, revenue: 1000, price: 120, rank: 1 }, '2024-02': { units: 12, revenue: 1200, price: 120, rank: 1 } },
  },
  {
    asin: 'A2', brand: 'Acme', isNew: false,
    tags: { material: 'MDF', style: 'Modern', color: 'Black', drawerLayout: '3+3' },
    monthly: { '2024-01': { units: 5, revenue: 250, price: 50, rank: 5 } },
  },
  {
    asin: 'B1', brand: 'Nova', isNew: false,
    tags: { material: 'Solid Wood', style: 'Farmhouse', color: 'Brown', drawerLayout: '2+3' },
    monthly: { '2024-01': { units: 8, revenue: 800, price: 200, rank: 2 }, '2024-02': { units: 8, revenue: 800, price: 200, rank: 2 } },
  },
];
const months = collectMonths(recs);

describe('category-research analytics — 聚合数学', () => {
  it('collectMonths 升序去重', () => {
    expect(months).toEqual(['2024-01', '2024-02']);
  });

  it('月度趋势:营收/件数/价位段/材质 + 环比', () => {
    const t = computeMonthlyTrend(recs, months, DRESSER_SCHEMA);
    // 2024-01: 1000+250+800
    expect(t[0].revenue).toBe(2050);
    expect(t[0].units).toBe(23);
    expect(t[0].byPriceBand['<$100']).toBe(250); // A2 @50
    expect(t[0].byPriceBand['$100–150']).toBe(1000); // A1 @120
    expect(t[0].byPriceBand['$200–300']).toBe(800); // B1 @200
    expect(t[0].byMaterial['Solid Wood']).toBe(1800); // A1+B1
    expect(t[0].mom).toBeNull();
    // 2024-02: 1200+800
    expect(t[1].revenue).toBe(2000);
    expect(t[1].mom).toBe(-0.0244); // (2000-2050)/2050
    expect(t[1].yoy).toBeNull();
  });

  it('季度:品牌集中度 + 新vs老', () => {
    const q = computeQuarterly(recs, months, DRESSER_SCHEMA);
    expect(q).toHaveLength(1);
    expect(q[0].quarter).toBe('2024-Q1');
    expect(q[0].totalRevenue).toBe(4050);
    expect(q[0].brandConcentration.totalBrands).toBe(2);
    expect(q[0].brandConcentration.top50Share).toBe(1);
    expect(q[0].brandConcentration.top10[0]).toMatchObject({ brand: 'Acme', revenue: 2450, share: 0.6049 });
    // 新品=A1(isNew) → 1000+1200=2200,1 个 ASIN
    expect(q[0].newVsOld.new).toMatchObject({ revenue: 2200, asins: 1, share: 0.5432 });
    expect(q[0].newVsOld.old.asins).toBe(2);
  });

  it('市占率:某月各风格销售额占比', () => {
    const ms = computeMarketShareTrend(recs, months, DRESSER_SCHEMA);
    const jan = ms.style.series[0];
    expect(jan.month).toBe('2024-01');
    expect(jan.share['Modern']).toBe(0.6098); // (1000+250)/2050
    expect(jan.share['Farmhouse']).toBe(0.3902); // 800/2050
  });

  it('竞品:按营收排序 + 市占 + ASIN 数 + 主材质', () => {
    const c = computeCompetitors(recs);
    expect(c[0]).toMatchObject({ brand: 'Acme', revenue: 2450, marketShare: 0.6049, asinCount: 2, topMaterial: 'Solid Wood', topStyle: 'Modern' });
    expect(c[0].priceRange).toEqual({ min: 50, max: 120 });
    expect(c[1]).toMatchObject({ brand: 'Nova', revenue: 1600, asinCount: 1 });
  });

  it('quarterOf 季度映射', () => {
    expect(quarterOf('2024-03')).toBe('2024-Q1');
    expect(quarterOf('2024-04')).toBe('2024-Q2');
    expect(quarterOf('2024-12')).toBe('2024-Q4');
  });
});
