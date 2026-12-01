'use client';

/**
 * 品类调研报告图表 —— 全部 recharts,经 next/dynamic(ssr:false) 懒加载,
 * recharts 不进入详情页首屏 chunk。数据来自分析阶段产出的确定性报告(CrReportData)。
 */

import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CrReportData } from '@/lib/api';

// 品牌橙打头的离散色盘,堆叠/分类图轮转取色
const PALETTE = [
  '#9383BC', '#6B8E9E', '#C2A878', '#7FA889', '#9B7EBD',
  '#D98E73', '#5C8AA8', '#B5896B', '#8AA06F', '#C77E9E',
  '#8C9BAE', '#B0976B',
];

function fmtUsd(v: number): string {
  if (v == null || !isFinite(v)) return '—';
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
  return `$${Math.round(v)}`;
}
function fmtPct(v: number): string {
  if (v == null || !isFinite(v)) return '—';
  return `${(v * 100).toFixed(1)}%`;
}

const CardBox = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <div className="bg-white border border-cream-400 rounded-xl shadow-soft p-5">
    <div className="mb-3">
      <h3 className="font-serif text-lg text-ink-900">{title}</h3>
      {hint && <p className="text-xs text-ink-400 mt-0.5">{hint}</p>}
    </div>
    {children}
  </div>
);

// ─── 1. 月度销售额 & 销量趋势 ───
function MonthlyTrendChart({ data }: { data: CrReportData['monthlyTrend'] }) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis yAxisId="rev" tickFormatter={fmtUsd} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={56} />
        <YAxis yAxisId="units" orientation="right" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={48} />
        <Tooltip
          formatter={(v: any, name: any) => (name === '销售额' ? fmtUsd(Number(v)) : `${v}`)}
          labelStyle={{ fontSize: 12 }}
          contentStyle={{ fontSize: 12, borderRadius: 8, background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Area yAxisId="rev" type="monotone" dataKey="revenue" name="销售额" stroke="#9383BC" fill="#9383BC" fillOpacity={0.18} strokeWidth={2} />
        <Line yAxisId="units" type="monotone" dataKey="units" name="销量" stroke="#6B8E9E" strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

// ─── 2. 季度品牌集中度(TOP50 份额)───
function BrandConcentrationChart({ data }: { data: CrReportData['quarterly'] }) {
  const rows = data.map((q) => ({
    quarter: q.quarter,
    top50Share: q.brandConcentration?.top50Share ?? 0,
    totalBrands: q.brandConcentration?.totalBrands ?? 0,
  }));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={rows} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="quarter" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis yAxisId="share" tickFormatter={(v) => `${Math.round(v * 100)}%`} domain={[0, 1]} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={44} />
        <YAxis yAxisId="brands" orientation="right" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={40} />
        <Tooltip
          formatter={(v: any, name: any) => (name === 'TOP50 份额' ? fmtPct(Number(v)) : `${v} 个`)}
          contentStyle={{ fontSize: 12, borderRadius: 8, background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar yAxisId="brands" dataKey="totalBrands" name="品牌数" fill="#C2A878" fillOpacity={0.55} radius={[4, 4, 0, 0]} barSize={26} />
        <Line yAxisId="share" type="monotone" dataKey="top50Share" name="TOP50 份额" stroke="#9383BC" strokeWidth={2.5} dot={{ r: 3 }} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

// ─── 3. 市占趋势(按维度堆叠)───
function MarketShareChart({ trend }: { trend: CrReportData['marketShareTrend'] }) {
  const dims = useMemo(() => Object.keys(trend ?? {}), [trend]);
  const [dim, setDim] = useState<string>(dims[0] ?? '');
  const block = trend?.[dim];

  // 把 series[{month, share:{k:v}}] 摊平成 recharts 行:{month, k1, k2, ...},并取出全部 key
  const { rows, keys } = useMemo(() => {
    if (!block?.series?.length) return { rows: [] as any[], keys: [] as string[] };
    const keySet = new Set<string>();
    block.series.forEach((s) => Object.keys(s.share ?? {}).forEach((k) => keySet.add(k)));
    // 按末月份额排序,取前 8 个,其余归入「其他」,避免色盘爆炸
    const last = block.series[block.series.length - 1]?.share ?? {};
    const ranked = Array.from(keySet).sort((a, b) => (last[b] ?? 0) - (last[a] ?? 0));
    const top = ranked.slice(0, 8);
    const rest = ranked.slice(8);
    const rows = block.series.map((s) => {
      const row: any = { month: s.month };
      let other = 0;
      for (const k of ranked) {
        const val = s.share?.[k] ?? 0;
        if (top.includes(k)) row[k] = val;
        else other += val;
      }
      if (rest.length) row['其他'] = other;
      return row;
    });
    return { rows, keys: rest.length ? [...top, '其他'] : top };
  }, [block]);

  if (!dims.length) return <div className="text-sm text-ink-400 py-10 text-center">暂无市占数据</div>;

  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-3">
        {dims.map((d) => (
          <button
            key={d}
            onClick={() => setDim(d)}
            className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
              d === dim ? 'bg-claude-50 text-claude-700 border-claude-200 font-medium' : 'bg-white text-ink-500 border-cream-400 hover:border-ink-300'
            }`}
          >
            {trend[d]?.label ?? d}
          </button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart data={rows} margin={{ top: 8, right: 12, left: 4, bottom: 0 }} stackOffset="expand">
          <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
          <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
          <YAxis tickFormatter={(v) => `${Math.round(v * 100)}%`} domain={[0, 1]} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={44} />
          <Tooltip formatter={(v: any) => fmtPct(Number(v))} contentStyle={{ fontSize: 12, borderRadius: 8, background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {keys.map((k, i) => (
            <Area
              key={k}
              type="monotone"
              dataKey={k}
              name={k}
              stackId="share"
              stroke={PALETTE[i % PALETTE.length]}
              fill={PALETTE[i % PALETTE.length]}
              fillOpacity={0.78}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

// ─── 4. 竞品份额(TOP 品牌)───
function CompetitorsChart({ data }: { data: CrReportData['competitors'] }) {
  const rows = data.slice(0, 12).map((c) => ({ brand: c.brand || '(未知)', marketShare: c.marketShare, revenue: c.revenue }));
  const h = Math.max(200, rows.length * 30 + 30);
  return (
    <ResponsiveContainer width="100%" height={h}>
      <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" horizontal={false} />
        <XAxis type="number" tickFormatter={(v) => `${Math.round(v * 100)}%`} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis type="category" dataKey="brand" width={110} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip
          formatter={(v: any, name: any) => (name === '市占' ? fmtPct(Number(v)) : fmtUsd(Number(v)))}
          contentStyle={{ fontSize: 12, borderRadius: 8, background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }}
        />
        <Bar dataKey="marketShare" name="市占" radius={[0, 4, 4, 0]} barSize={18}>
          {rows.map((_, i) => (
            <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ReportCharts({ data }: { data: CrReportData }) {
  const latestQ = data.quarterly?.[data.quarterly.length - 1];
  return (
    <div className="space-y-5">
      <CardBox title="月度销售额 & 销量趋势" hint={`${data.meta.months.length} 个月 · ${data.meta.uniqueAsins} 个唯一 ASIN`}>
        <MonthlyTrendChart data={data.monthlyTrend} />
      </CardBox>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <CardBox title="品牌集中度" hint="季度 TOP50 销售额份额 + 在售品牌数">
          {data.quarterly?.length ? <BrandConcentrationChart data={data.quarterly} /> : <Empty />}
        </CardBox>
        <CardBox title="新品 vs 老品" hint="最新季度按销售额(上架 6 个月内为新品)">
          {latestQ ? <NewVsOld q={latestQ} /> : <Empty />}
        </CardBox>
      </div>

      <CardBox title="市占趋势" hint="按维度堆叠的月度销售额份额(切换维度查看)">
        <MarketShareChart trend={data.marketShareTrend} />
      </CardBox>

      <CardBox title="竞品份额" hint="TOP 品牌按全周期销售额份额">
        {data.competitors?.length ? <CompetitorsChart data={data.competitors} /> : <Empty />}
      </CardBox>
    </div>
  );
}

function Empty() {
  return <div className="text-sm text-ink-400 py-10 text-center">暂无数据</div>;
}

function NewVsOld({ q }: { q: CrReportData['quarterly'][number] }) {
  const nv = q.newVsOld;
  if (!nv) return <Empty />;
  const rows = [
    { k: '新品', share: nv.new?.share ?? 0, revenue: nv.new?.revenue ?? 0, asins: nv.new?.asins ?? 0, color: '#9383BC' },
    { k: '老品', share: nv.old?.share ?? 0, revenue: nv.old?.revenue ?? 0, asins: nv.old?.asins ?? 0, color: '#6B8E9E' },
  ];
  return (
    <div>
      <div className="flex h-7 rounded-lg overflow-hidden border border-cream-400 mb-4">
        {rows.map((r) => (
          <div
            key={r.k}
            style={{ width: `${Math.max(0, (r.share ?? 0) * 100)}%`, background: r.color }}
            className="flex items-center justify-center text-[11px] text-white font-medium"
            title={`${r.k} ${fmtPct(r.share)}`}
          >
            {r.share >= 0.08 ? `${r.k} ${fmtPct(r.share)}` : ''}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {rows.map((r) => (
          <div key={r.k} className="rounded-lg border border-cream-400 p-3">
            <div className="flex items-center gap-1.5 text-xs text-ink-500">
              <span className="w-2 h-2 rounded-full" style={{ background: r.color }} /> {r.k}
            </div>
            <div className="mt-1 font-serif text-xl text-ink-900">{fmtPct(r.share)}</div>
            <div className="text-[11px] text-ink-400 mt-0.5">{fmtUsd(r.revenue)} · {r.asins} 个 ASIN</div>
          </div>
        ))}
      </div>
    </div>
  );
}
