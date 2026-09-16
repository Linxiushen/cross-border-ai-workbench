import { priceBandOf, TagSchema } from './tag-schemas';

/**
 * 品类调研分析 —— **纯函数**(不依赖 prisma / nest),便于单测、复用、可复现。
 * AnalysisService 只负责取数 + 落库,真正的聚合逻辑全在这里。
 */

export interface MonthCell {
  units: number | null;
  revenue: number | null;
  price: number | null;
  rank: number | null;
}
export interface AnalyzableRecord {
  asin: string;
  brand: string | null;
  isNew: boolean | null;
  tags: Record<string, any> | null;
  monthly: Record<string, MonthCell> | null;
}

/** 全部出现过的月份(升序) */
export function collectMonths(records: AnalyzableRecord[]): string[] {
  const set = new Set<string>();
  for (const r of records) if (r.monthly) for (const m of Object.keys(r.monthly)) set.add(m);
  return [...set].sort();
}

/** 1. 月度趋势:大盘 + 按材质 + 按价位段;含同比(YoY)/环比(MoM) */
export function computeMonthlyTrend(records: AnalyzableRecord[], months: string[], schema: TagSchema) {
  const series = months.map((m) => {
    let revenue = 0;
    let units = 0;
    const byMaterial: Record<string, number> = {};
    const byPriceBand: Record<string, number> = {};
    for (const r of records) {
      const cell = r.monthly?.[m];
      if (!cell) continue;
      const rev = cell.revenue ?? 0;
      revenue += rev;
      units += cell.units ?? 0;
      add(byMaterial, String(r.tags?.material ?? '未知'), rev);
      add(byPriceBand, priceBandOf(schema, cell.price), rev);
    }
    return {
      month: m,
      revenue: round2(revenue),
      units,
      byMaterial: round2map(byMaterial),
      byPriceBand: round2map(byPriceBand),
      mom: null as number | null,
      yoy: null as number | null,
    };
  });
  for (let i = 0; i < series.length; i++) {
    const prev = series[i - 1];
    const yoy = series[i - 12];
    series[i].mom = prev && prev.revenue > 0 ? round4((series[i].revenue - prev.revenue) / prev.revenue) : null;
    series[i].yoy = yoy && yoy.revenue > 0 ? round4((series[i].revenue - yoy.revenue) / yoy.revenue) : null;
  }
  return series;
}

/** 2. 季度趋势:品牌集中度 / 价位×材质 / 新vs老 / 风格·布局分布 */
export function computeQuarterly(records: AnalyzableRecord[], months: string[], schema: TagSchema) {
  const quarters = [...new Set(months.map(quarterOf))].sort();
  return quarters.map((q) => {
    const qMonths = months.filter((m) => quarterOf(m) === q);
    const byBrand: Record<string, number> = {};
    const byPriceBandMaterial: Record<string, Record<string, number>> = {};
    const styleDist: Record<string, number> = {};
    const layoutDist: Record<string, number> = {};
    let total = 0;
    const newOld = { new: { revenue: 0, count: new Set<string>() }, old: { revenue: 0, count: new Set<string>() } };

    for (const r of records) {
      let recQuarterRev = 0;
      for (const m of qMonths) {
        const cell = r.monthly?.[m];
        if (!cell) continue;
        const rev = cell.revenue ?? 0;
        recQuarterRev += rev;
        total += rev;
        const band = priceBandOf(schema, cell.price);
        const mat = String(r.tags?.material ?? '未知');
        byPriceBandMaterial[band] = byPriceBandMaterial[band] ?? {};
        add(byPriceBandMaterial[band], mat, rev);
      }
      if (recQuarterRev > 0) {
        add(byBrand, r.brand ?? '未知', recQuarterRev);
        add(styleDist, String(r.tags?.style ?? '未知'), recQuarterRev);
        add(layoutDist, String(r.tags?.drawerLayout ?? '未知'), recQuarterRev);
        const bucket = r.isNew ? newOld.new : newOld.old;
        bucket.revenue += recQuarterRev;
        bucket.count.add(r.asin);
      }
    }

    const brandsSorted = Object.entries(byBrand).sort((a, b) => b[1] - a[1]);
    const top50Rev = brandsSorted.slice(0, 50).reduce((s, [, v]) => s + v, 0);
    return {
      quarter: q,
      totalRevenue: round2(total),
      brandConcentration: {
        totalBrands: brandsSorted.length,
        top50Share: total > 0 ? round4(top50Rev / total) : null,
        top10: brandsSorted.slice(0, 10).map(([brand, rev]) => ({ brand, revenue: round2(rev), share: total > 0 ? round4(rev / total) : null })),
      },
      priceBandByMaterial: mapmapRound2(byPriceBandMaterial),
      newVsOld: {
        new: { revenue: round2(newOld.new.revenue), asins: newOld.new.count.size, share: total > 0 ? round4(newOld.new.revenue / total) : null },
        old: { revenue: round2(newOld.old.revenue), asins: newOld.old.count.size, share: total > 0 ? round4(newOld.old.revenue / total) : null },
      },
      styleDistribution: round2map(styleDist),
      layoutDistribution: round2map(layoutDist),
    };
  });
}

/** 3. 市占率月度变化:布局/颜色/风格/价位段,每月各取值的销售额占比 */
export function computeMarketShareTrend(records: AnalyzableRecord[], months: string[], schema: TagSchema) {
  const dims: Array<{ key: string; label: string; valueOf: (r: AnalyzableRecord, cell: MonthCell) => string }> = [
    { key: 'drawerLayout', label: '抽屉布局', valueOf: (r) => String(r.tags?.drawerLayout ?? '未知') },
    { key: 'color', label: '颜色', valueOf: (r) => String(r.tags?.color ?? '未知') },
    { key: 'style', label: '风格', valueOf: (r) => String(r.tags?.style ?? '未知') },
    { key: 'priceBand', label: '价位段', valueOf: (_r, cell) => priceBandOf(schema, cell.price) },
  ];
  const out: Record<string, any> = {};
  for (const dim of dims) {
    const perMonth = months.map((m) => {
      const byVal: Record<string, number> = {};
      let total = 0;
      for (const r of records) {
        const cell = r.monthly?.[m];
        if (!cell) continue;
        const rev = cell.revenue ?? 0;
        total += rev;
        add(byVal, dim.valueOf(r, cell), rev);
      }
      const share: Record<string, number> = {};
      if (total > 0) for (const [k, v] of Object.entries(byVal)) share[k] = round4(v / total);
      return { month: m, total: round2(total), share };
    });
    out[dim.key] = { label: dim.label, series: perMonth };
  }
  return out;
}

/** 4. 竞品品牌清单 + 产品线/市占特征 */
export function computeCompetitors(records: AnalyzableRecord[]) {
  const byBrand = new Map<string, { revenue: number; asins: Set<string>; materials: Record<string, number>; styles: Record<string, number>; prices: number[] }>();
  for (const r of records) {
    const brand = r.brand ?? '未知';
    const total = r.monthly ? Object.values(r.monthly).reduce((s, c) => s + (c.revenue ?? 0), 0) : 0;
    if (total <= 0) continue;
    let b = byBrand.get(brand);
    if (!b) { b = { revenue: 0, asins: new Set(), materials: {}, styles: {}, prices: [] }; byBrand.set(brand, b); }
    b.revenue += total;
    b.asins.add(r.asin);
    if (r.tags?.material) add(b.materials, String(r.tags.material), total);
    if (r.tags?.style) add(b.styles, String(r.tags.style), total);
    const lastPrice = r.monthly ? Object.values(r.monthly).map((c) => c.price).filter((p): p is number => p != null).pop() : null;
    if (lastPrice != null) b.prices.push(lastPrice);
  }
  const grandTotal = [...byBrand.values()].reduce((s, b) => s + b.revenue, 0);
  return [...byBrand.entries()]
    .map(([brand, b]) => ({
      brand,
      revenue: round2(b.revenue),
      marketShare: grandTotal > 0 ? round4(b.revenue / grandTotal) : null,
      asinCount: b.asins.size,
      topMaterial: topKey(b.materials),
      topStyle: topKey(b.styles),
      priceRange: b.prices.length ? { min: Math.min(...b.prices), max: Math.max(...b.prices) } : null,
    }))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 100);
}

// ── helpers
function add(obj: Record<string, number>, key: string, v: number) {
  obj[key] = (obj[key] ?? 0) + v;
}
function topKey(obj: Record<string, number>): string | null {
  const e = Object.entries(obj).sort((a, b) => b[1] - a[1])[0];
  return e ? e[0] : null;
}
export function quarterOf(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
function round2map(obj: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = round2(v);
  return out;
}
function mapmapRound2(obj: Record<string, Record<string, number>>): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = round2map(v);
  return out;
}
