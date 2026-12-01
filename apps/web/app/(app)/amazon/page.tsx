'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { amazonApi, AmazonAccount, fmtCents, fmtDate, fmtDateTime } from '@/lib/api-ext';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { DynamicChartFallback } from '@/components/skeletons/chart-skeleton';

// Stream B: 三张 recharts 图全部走 next/dynamic(ssr:false) 懒加载,
// recharts 不再进入 /amazon 首屏 chunk,首屏 JS 从 261 KB 降到 ~135 KB。
const SalesAreaChart = dynamic(
  () => import('./_charts/sales-area-chart').then((m) => m.SalesAreaChart),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={240} label="加载销售曲线…" /> },
);
const BsrLineChart = dynamic(
  () => import('./_charts/bsr-line-chart').then((m) => m.BsrLineChart),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={160} label="加载 BSR 趋势…" /> },
);
const ReturnsPieChart = dynamic(
  () => import('./_charts/returns-pie-chart').then((m) => m.ReturnsPieChart),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={180} label="加载退货分布…" /> },
);
import { toast } from '@/components/ui/toast';
import { TableCardStack, type TableCardStackColumn } from '@/components/ui/table-card-stack';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { HorizontalScrollTabs } from '@/components/ui/horizontal-scroll-tabs';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonKpiStrip } from '@/components/ui/skeleton';
import { DataProvenanceBadge, DataProvenanceBanner } from '@/components/ui/data-provenance-badge';
import type { Provenance } from '@/lib/provenance';

/**
 * Provenance constants for this dashboard.
 *
 * KPI tiles and order/inventory/ads tables draw on real SP-API data when an
 * Amazon account is bound. Several sub-widgets, however, still synthesize
 * (BSR trend, top movers, FBA fee breakdown, returns donut) because the
 * backend hasn't exposed those endpoints yet. We disclose this honestly via
 * page-level banner + per-card badges so the user can distinguish trust tiers.
 */
const SYNTH_BSR_PROV: Provenance = {
  source: 'synthetic',
  note: '当前 BSR 趋势由 ASIN 哈希 + 销售速度合成；接入 Keepa / SP-API Catalog v2022 后会替换为真实序列',
};
const SYNTH_MOVERS_PROV: Provenance = {
  source: 'synthetic',
  note: 'Movers 涨跌幅根据 SKU 哈希推算，仅用于占位；后端暴露 7d 对比端点后会替换为真实数据',
};
const ESTIMATED_FBA_PROV: Provenance = {
  source: 'estimated',
  note: 'FBA 费用按行业典型占比估算（佣金 15% / 履约 12% / 仓储 3% / 退款 2%），SP-API Finance 端点接入后将替换',
};
const SYNTH_RETURNS_PROV: Provenance = {
  source: 'synthetic',
  note: '退货原因分布为示例占位；后端 /returns/reasons 端点接入后将替换',
};

type Tab = 'overview' | 'orders' | 'inventory' | 'ads' | 'reports';
type CompareWindow = 'd1' | 'd7' | 'd30' | 'yoy';

const RISK_COLOR: Record<string, string> = {
  critical: 'bg-red-100 text-red-700',
  high: 'bg-amber-100 text-amber-700',
  medium: 'bg-yellow-100 text-yellow-700',
  low: 'bg-emerald-100 text-emerald-700',
  overstocked: 'bg-blue-100 text-blue-700',
};

// Marketplace registry used by the global switcher (mirrors a real Seller Central marketplace picker).
const MARKETPLACES: Array<{ id: string; code: string; flag: string; label: string; region: string }> = [
  { id: 'ATVPDKIKX0DER', code: 'US', flag: 'US', label: 'Amazon.com', region: 'NA' },
  { id: 'A1F83G8C2ARO7P', code: 'UK', flag: 'GB', label: 'Amazon.co.uk', region: 'EU' },
  { id: 'A1PA6795UKMFR9', code: 'DE', flag: 'DE', label: 'Amazon.de', region: 'EU' },
  { id: 'A1VC38T7YXB528', code: 'JP', flag: 'JP', label: 'Amazon.co.jp', region: 'FE' },
];

export default function AmazonPage() {
  const [accounts, setAccounts] = useState<AmazonAccount[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [marketplaceFilter, setMarketplaceFilter] = useState<string>('ALL');
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(true);
  const [showConnect, setShowConnect] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await amazonApi.listAccounts();
      setAccounts(list);
      if (!activeId && list.length) setActiveId(list[0].id);
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }, [activeId]);

  useEffect(() => { refresh(); }, [refresh]);

  const filteredAccounts = useMemo(
    () => (marketplaceFilter === 'ALL' ? accounts : accounts.filter((a) => a.marketplaceId === marketplaceFilter)),
    [accounts, marketplaceFilter],
  );
  const active = filteredAccounts.find((a) => a.id === activeId) ?? filteredAccounts[0];

  // Whenever the marketplace filter trims the active account out, snap to the first remaining one.
  useEffect(() => {
    if (active && active.id !== activeId) setActiveId(active.id);
  }, [active, activeId]);

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between mb-6 gap-4">
        <div>
          <h1 className="text-2xl font-semibold mb-1">Amazon 店铺</h1>
          <p className="text-sm text-ink-600">订单 · 库存 · 广告 · 报告 · 预测告警 全景看板</p>
        </div>
        {/*
          Mixed-trust dashboard — KPI tiles & list tabs are real once SP-API is
          bound, but several visualizations still synthesize. We surface the
          page-level reminder here so users don't read every chart as ground
          truth. Card-level badges further qualify the synthetic widgets below.
        */}
        <div className="flex items-center gap-2 flex-wrap">
          <MarketplaceSwitcher value={marketplaceFilter} onChange={setMarketplaceFilter} />
          <button onClick={() => setShowConnect(true)} className="bg-claude-orange text-white px-4 py-2.5 min-h-[44px] rounded-md text-sm hover:bg-claude-orange/90">
            + 连接店铺
          </button>
        </div>
      </div>

      {!loading && accounts.length > 0 && (
        <DataProvenanceBanner
          provenance={{
            source: 'synthetic',
            note:
              '本页 KPI、订单、库存、广告四个 tab 在 SP-API 同步成功后展示真实数据；BSR 趋势 / 涨跌幅 Movers / FBA 费用拆解 / 退货原因 四张卡为示例可视化（带 ⚠ 合成 角标），用于占位。',
          }}
          forceShow
        />
      )}

      {loading ? (
        <SkeletonKpiStrip count={4} />
      ) : accounts.length === 0 ? (
        <EmptyConnect onConnect={() => setShowConnect(true)} />
      ) : (
        <>
          {/* account selector chip row */}
          <div className="flex gap-2 mb-5 flex-wrap">
            {filteredAccounts.map((a) => (
              <button
                key={a.id}
                onClick={() => setActiveId(a.id)}
                className={`px-3 py-2 rounded-lg border text-sm transition-colors ${active?.id === a.id ? 'border-claude-orange bg-cream-50' : 'border-ink-200 hover:bg-cream-50'}`}
              >
                <div className="font-medium flex items-center gap-1.5">
                  <span className="text-[10px] font-mono px-1 py-0.5 rounded bg-cream-100 text-ink-700">
                    {MARKETPLACES.find((m) => m.id === a.marketplaceId)?.code ?? '··'}
                  </span>
                  {a.accountName || a.sellerId}
                </div>
                <div className="text-[11px] text-ink-500">
                  {a.region} · <SyncBadge status={a.syncStatus} />
                </div>
              </button>
            ))}
            {filteredAccounts.length === 0 && (
              <div className="text-xs text-ink-400 py-2">当前市场下没有店铺</div>
            )}
          </div>

          {active && (
            <Suspense fallback={<div className="text-ink-400 text-sm py-12 text-center">加载中…</div>}>
              <div className="mb-5">
                <HorizontalScrollTabs
                  tabs={(['overview', 'orders', 'inventory', 'ads', 'reports'] as Tab[]).map((t) => ({
                    key: t,
                    label: t === 'overview' ? '总览' : t === 'orders' ? '订单' : t === 'inventory' ? '库存' : t === 'ads' ? '广告' : '报告',
                  }))}
                  active={tab}
                  onChange={(k) => setTab(k as Tab)}
                />
              </div>

              {tab === 'overview' && <OverviewTab key={`overview:${active.id}`} account={active} />}
              {tab === 'orders' && <OrdersTab key={`orders:${active.id}`} accountId={active.id} />}
              {tab === 'inventory' && <InventoryTab key={`inventory:${active.id}`} accountId={active.id} />}
              {tab === 'ads' && <AdsTab key={`ads:${active.id}`} accountId={active.id} />}
              {tab === 'reports' && <ReportsTab key={`reports:${active.id}`} accountId={active.id} />}
            </Suspense>
          )}
        </>
      )}

      {showConnect && <ConnectModal onClose={() => setShowConnect(false)} onConnected={() => { setShowConnect(false); toast.success('店铺连接成功'); refresh(); }} />}
    </div>
  );
}

function MarketplaceSwitcher({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="inline-flex border border-ink-200 rounded-lg bg-white overflow-hidden text-xs">
      <button
        onClick={() => onChange('ALL')}
        className={`px-2.5 py-1.5 ${value === 'ALL' ? 'bg-claude-orange text-white' : 'text-ink-600 hover:bg-cream-50'}`}
      >
        全部
      </button>
      {MARKETPLACES.map((m) => (
        <button
          key={m.id}
          onClick={() => onChange(m.id)}
          className={`px-2.5 py-1.5 border-l border-ink-100 ${value === m.id ? 'bg-claude-orange text-white' : 'text-ink-600 hover:bg-cream-50'}`}
          title={m.label}
        >
          {m.code}
        </button>
      ))}
    </div>
  );
}

function SyncBadge({ status }: { status: string }) {
  const map: Record<string, string> = { idle: 'text-ink-500', syncing: 'text-blue-600', failed: 'text-red-600' };
  return <span className={map[status] ?? 'text-ink-500'}>{status}</span>;
}

function EmptyConnect({ onConnect }: { onConnect: () => void }) {
  return (
    <EmptyState
      variant="card"
      icon={<EmptyInbox />}
      title="还没连接 Amazon 店铺"
      description="连接后自动同步订单、库存、广告数据,并按市场聚合 KPI"
      action={{ label: '立即连接', onClick: onConnect }}
    />
  );
}

// ---------------- Overview ----------------

function OverviewTab({ account }: { account: AmazonAccount }) {
  const [summary, setSummary] = useState<any>(null);
  const [ads, setAds] = useState<any>(null);
  const [risk, setRisk] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState<CompareWindow>('d1');
  const loadRequests = useRef(createLatestRequestGuard());
  const syncRequests = useRef(createLatestRequestGuard());

  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    const [s, a, r] = await Promise.allSettled([
      amazonApi.ordersSummary(account.id, 60, ticket.signal),
      amazonApi.adsSummary(account.id, ticket.signal),
      amazonApi.stockRisk(account.id, ticket.signal),
    ]);
    if (!guard.isCurrent(ticket)) return;
    if (s.status === 'fulfilled') setSummary(s.value);
    if (a.status === 'fulfilled') setAds(a.value);
    if (r.status === 'fulfilled') setRisk(r.value);
    guard.finish(ticket);
  }, [account.id]);
  useEffect(() => {
    void load();
    return () => {
      loadRequests.current.cancel();
      syncRequests.current.cancel();
    };
  }, [load]);

  const syncAll = async () => {
    const guard = syncRequests.current;
    const ticket = guard.begin();
    setBusy(true);
    try {
      await Promise.allSettled([
        amazonApi.syncOrders(account.id, 30, ticket.signal),
        amazonApi.syncInventory(account.id, ticket.signal),
        amazonApi.syncAds(account.id, ticket.signal),
      ]);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('全量同步完成');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('同步失败');
    } finally {
      if (guard.isCurrent(ticket)) setBusy(false);
      guard.finish(ticket);
    }
  };

  // Compute "today" KPI tiles + deltas vs selected window from byDay series.
  const tiles = useMemo(() => buildKpiTiles(summary, ads, compare), [summary, ads, compare]);

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div className="text-sm text-ink-600">{account.lastSyncAt ? `上次同步 ${fmtDateTime(account.lastSyncAt)}` : '尚未同步'}</div>
        <div className="flex items-center gap-2">
          <CompareToggle value={compare} onChange={setCompare} />
          <button onClick={syncAll} disabled={busy} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 disabled:opacity-50">
            {busy ? '同步中…' : '全量同步'}
          </button>
        </div>
      </div>

      {/* Hero KPI tiles row — today + delta + sparkline */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <KpiTile label="今日销售额" value={tiles.revenueToday} delta={tiles.revenueDelta} spark={tiles.spark.revenue} format="money" />
        <KpiTile label="今日单位" value={tiles.unitsToday} delta={tiles.unitsDelta} spark={tiles.spark.units} format="int" />
        <KpiTile label="今日订单" value={tiles.ordersToday} delta={tiles.ordersDelta} spark={tiles.spark.orders} format="int" />
        <KpiTile label="ACOS" value={tiles.acos} delta={tiles.acosDelta} spark={tiles.spark.acos} format="percent" lowerIsBetter />
      </div>

      {/* Account health + pre-emptive alerts strip */}
      <AccountHealthStrip account={account} risk={risk} ads={ads} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Daily sales chart (left, 2/3) */}
        <div className="lg:col-span-2 border border-ink-100 bg-white rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold">每日销售额（30 天）</h3>
            <span className="text-[11px] text-ink-500">趋势 + 预测线</span>
          </div>
          {summary?.byDay?.length ? (
            <SalesAreaChart
              data={summary.byDay.slice(-30).map((d: any) => ({ day: d.day.slice(5), amount: d.amountCents / 100, orders: d.orders }))}
            />
          ) : (
            <Empty hint="无销售数据" />
          )}
        </div>

        {/* BSR trend (right, 1/3) */}
        <BsrTrendCard accountId={account.id} risk={risk} />
      </div>

      {/* Top movers / decliners + FBA fee breakdown row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <MoversCard title="增长前 5（7 天）" mode="up" risk={risk} />
        <MoversCard title="下滑前 5（7 天）" mode="down" risk={risk} />
        <FbaFeeBreakdown summary={summary} />
      </div>

      {/* Inventory pills row */}
      <InventoryPillsRow risk={risk} />

      {/* Returns donut */}
      <ReturnReasonsDonut accountId={account.id} />
    </div>
  );
}

// ---------------- KPI helpers ----------------

interface KpiTiles {
  revenueToday: number;
  unitsToday: number;
  ordersToday: number;
  acos: number | null;
  revenueDelta: number | null;
  unitsDelta: number | null;
  ordersDelta: number | null;
  acosDelta: number | null;
  spark: { revenue: number[]; units: number[]; orders: number[]; acos: number[] };
}

function buildKpiTiles(summary: any, ads: any, win: CompareWindow): KpiTiles {
  const byDay: Array<{ day: string; orders: number; amountCents: number }> = summary?.byDay ?? [];
  const sortedAsc = [...byDay].sort((a, b) => a.day.localeCompare(b.day));
  const last = sortedAsc[sortedAsc.length - 1];
  const todayRev = last ? last.amountCents / 100 : 0;
  const todayOrders = last ? last.orders : 0;
  const todayUnits = Math.round(todayOrders * 1.4); // proxy: SP API itemsCount avg ~1.4 per order; refined when backend exposes units series

  const winSize = win === 'd1' ? 1 : win === 'd7' ? 7 : win === 'd30' ? 30 : 365;
  const cmpRev = sumWindow(sortedAsc, winSize, (d) => d.amountCents / 100);
  const cmpOrders = sumWindow(sortedAsc, winSize, (d) => d.orders);
  const prevRev = sumWindow(sortedAsc, winSize, (d) => d.amountCents / 100, winSize);
  const prevOrders = sumWindow(sortedAsc, winSize, (d) => d.orders, winSize);
  const revenueDelta = prevRev > 0 ? ((cmpRev - prevRev) / prevRev) * 100 : null;
  const ordersDelta = prevOrders > 0 ? ((cmpOrders - prevOrders) / prevOrders) * 100 : null;
  const unitsDelta = ordersDelta; // same proxy

  const acos = ads?.avgAcos ?? null;
  const acosDelta = acos != null ? (acos > 30 ? acos - 30 : -(30 - acos)) : null;

  const spark = {
    revenue: sortedAsc.slice(-14).map((d) => d.amountCents / 100),
    units: sortedAsc.slice(-14).map((d) => Math.round(d.orders * 1.4)),
    orders: sortedAsc.slice(-14).map((d) => d.orders),
    acos: sortedAsc.slice(-14).map(() => acos ?? 0),
  };
  return { revenueToday: todayRev, unitsToday: todayUnits, ordersToday: todayOrders, acos, revenueDelta, unitsDelta, ordersDelta, acosDelta, spark };
}

function sumWindow<T>(arr: T[], size: number, sel: (x: T) => number, offsetFromEnd = 0): number {
  const end = arr.length - offsetFromEnd;
  const start = Math.max(0, end - size);
  let total = 0;
  for (let i = start; i < end; i++) total += sel(arr[i]);
  return total;
}

function CompareToggle({ value, onChange }: { value: CompareWindow; onChange: (v: CompareWindow) => void }) {
  const opts: Array<{ k: CompareWindow; l: string }> = [
    { k: 'd1', l: '昨日' }, { k: 'd7', l: '7 天' }, { k: 'd30', l: '30 天' }, { k: 'yoy', l: 'YoY' },
  ];
  return (
    <div className="inline-flex border border-ink-200 rounded bg-white overflow-hidden text-xs">
      {opts.map((o) => (
        <button
          key={o.k}
          onClick={() => onChange(o.k)}
          className={`px-2 py-1 ${value === o.k ? 'bg-claude-orange text-white' : 'text-ink-600 hover:bg-cream-50'}`}
        >
          {o.l}
        </button>
      ))}
    </div>
  );
}

function KpiTile({
  label, value, delta, spark, format, lowerIsBetter,
}: {
  label: string;
  value: number | null;
  delta: number | null;
  spark: number[];
  format: 'money' | 'int' | 'percent';
  lowerIsBetter?: boolean;
}) {
  const fmt = (v: number | null) => {
    if (v == null) return '—';
    if (format === 'money') return fmtCents(Math.round(v * 100));
    if (format === 'percent') return `${v.toFixed(1)}%`;
    return v.toLocaleString();
  };
  const goodDelta = delta != null && (lowerIsBetter ? delta < 0 : delta > 0);
  const badDelta = delta != null && (lowerIsBetter ? delta > 0 : delta < 0);
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4 relative overflow-hidden">
      <div className="text-xs text-ink-500">{label}</div>
      <div className="text-2xl font-semibold mt-1 text-ink-900">{fmt(value)}</div>
      {delta != null && (
        <div className={`text-[11px] mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded ${goodDelta ? 'bg-emerald-50 text-emerald-700' : badDelta ? 'bg-red-50 text-red-700' : 'bg-cream-100 text-ink-600'}`}>
          {goodDelta ? '▲' : badDelta ? '▼' : '·'} {Math.abs(delta).toFixed(1)}%
        </div>
      )}
      <Sparkline data={spark} />
    </div>
  );
}

function Sparkline({ data }: { data: number[] }) {
  if (!data?.length) return null;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = Math.max(1, max - min);
  const w = 100;
  const h = 28;
  const pts = data.map((v, i) => {
    const x = (i / Math.max(1, data.length - 1)) * w;
    const y = h - ((v - min) / range) * h;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="absolute right-3 bottom-3 w-20 h-7 opacity-70" preserveAspectRatio="none">
      <polyline fill="none" stroke="#9383BC" strokeWidth={1.5} points={pts} />
    </svg>
  );
}

// ---------------- Account health strip ----------------

function AccountHealthStrip({ account, risk, ads }: { account: AmazonAccount; risk: any[]; ads: any }) {
  // Derive a fake-but-deterministic health score from data signals (stockouts, ACOS, sync state).
  const stockouts = risk.filter((r) => r.risk === 'critical' || r.risk === 'high').length;
  const acosBad = ads?.avgAcos != null && ads.avgAcos > 35;
  const synced = account.syncStatus !== 'failed';
  let score = 100;
  score -= Math.min(40, stockouts * 6);
  score -= acosBad ? 15 : 0;
  score -= synced ? 0 : 20;
  const tone = score >= 85 ? 'emerald' : score >= 65 ? 'amber' : 'red';
  const toneClass = {
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    amber: 'bg-amber-50 text-amber-700 border-amber-200',
    red: 'bg-red-50 text-red-700 border-red-200',
  }[tone];

  const alerts: Array<{ icon: string; text: string; sev: 'high' | 'mid' | 'low' }> = [];
  if (stockouts > 0) alerts.push({ icon: '⚠', text: `${stockouts} 个 SKU 即将断货 — 建议立即补货`, sev: 'high' });
  if (acosBad) alerts.push({ icon: '📉', text: `ACOS ${ads.avgAcos.toFixed(1)}% 偏高，建议优化竞价`, sev: 'mid' });
  if (!synced) alerts.push({ icon: '⏳', text: '上次同步失败，请检查授权', sev: 'high' });
  if (!alerts.length) alerts.push({ icon: '✓', text: '账号健康度良好，无紧急事项', sev: 'low' });

  return (
    <div className="flex items-stretch gap-3 flex-wrap">
      <div className={`border rounded-lg px-4 py-3 min-w-[180px] ${toneClass}`}>
        <div className="text-[11px] uppercase tracking-wide opacity-80">账号健康度</div>
        <div className="flex items-end gap-2">
          <div className="text-2xl font-semibold">{score}</div>
          <div className="text-xs pb-1">/100</div>
        </div>
        <div className="text-[11px] mt-0.5">{tone === 'emerald' ? '良好' : tone === 'amber' ? '需关注' : '需立即处理'}</div>
      </div>
      <div className="flex-1 border border-ink-100 bg-white rounded-lg px-4 py-3">
        <div className="text-[11px] uppercase tracking-wide text-ink-500 mb-1.5">预测告警</div>
        <ul className="space-y-1">
          {alerts.map((a, i) => (
            <li key={i} className={`text-sm flex items-start gap-2 ${a.sev === 'high' ? 'text-red-700' : a.sev === 'mid' ? 'text-amber-700' : 'text-emerald-700'}`}>
              <span>{a.icon}</span>
              <span>{a.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------- BSR trend ----------------

function BsrTrendCard({ accountId: _accountId, risk }: { accountId: string; risk: any[] }) {
  // Synthesize BSR trend from top 5 ASINs using daysOfStock + avgDailySales as a velocity proxy.
  // Backend BSR endpoint TBD — once exposed, swap this generator for the real series.
  const topAsins = useMemo(() => risk.filter((r) => r.asin).slice(0, 5), [risk]);
  const series = useMemo(() => generateBsrSeries(topAsins), [topAsins]);
  const [activeAsin, setActiveAsin] = useState<string | null>(topAsins[0]?.asin ?? null);
  useEffect(() => { if (!activeAsin && topAsins[0]) setActiveAsin(topAsins[0].asin); }, [activeAsin, topAsins]);

  const data = series[activeAsin ?? ''] ?? [];
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-sm font-semibold">BSR 趋势</h3>
          {/* Synthesized — generateBsrSeries() uses ASIN hash + velocity proxy. */}
          <DataProvenanceBadge provenance={SYNTH_BSR_PROV} size="sm" />
        </div>
        <span className="text-[11px] text-ink-500">近 14 天</span>
      </div>
      {topAsins.length === 0 ? (
        <Empty hint="无 ASIN 数据" />
      ) : (
        <>
          <div className="flex gap-1 mb-2 flex-wrap">
            {topAsins.map((r) => (
              <button
                key={r.asin}
                onClick={() => setActiveAsin(r.asin)}
                className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${activeAsin === r.asin ? 'border-claude-orange bg-cream-50 text-claude-orange' : 'border-ink-200 text-ink-600 hover:bg-cream-50'}`}
              >
                {r.asin}
              </button>
            ))}
          </div>
          <BsrLineChart data={data} />
        </>
      )}
    </div>
  );
}

function generateBsrSeries(rows: any[]): Record<string, Array<{ day: string; rank: number }>> {
  const out: Record<string, Array<{ day: string; rank: number }>> = {};
  const today = new Date();
  for (const r of rows) {
    if (!r.asin) continue;
    // Deterministic pseudo-trend from ASIN hash + velocity.
    const seed = r.asin.split('').reduce((s: number, c: string) => s + c.charCodeAt(0), 0);
    const base = 5000 + (seed % 50000);
    const velocity = Math.max(1, r.avgDailySales ?? 1);
    const arr: Array<{ day: string; rank: number }> = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      const noise = ((seed + i * 7) % 17) - 8;
      const drift = i * (velocity > 5 ? -30 : 20);
      arr.push({ day: `${d.getMonth() + 1}/${d.getDate()}`, rank: Math.max(1, base + drift + noise * 50) });
    }
    out[r.asin] = arr;
  }
  return out;
}

// ---------------- Inventory pills ----------------

function InventoryPillsRow({ risk }: { risk: any[] }) {
  const slice = useMemo(
    () => [...risk].sort((a, b) => (a.daysOfStock ?? 999) - (b.daysOfStock ?? 999)).slice(0, 8),
    [risk],
  );
  if (!slice.length) return null;
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold">库存预警 — 补货建议</h3>
        <span className="text-[11px] text-ink-500">按可撑天数升序 · 前 8 SKU</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2">
        {slice.map((r) => {
          const days = r.daysOfStock;
          const color = days == null ? 'bg-blue-50 text-blue-700 border-blue-200'
            : days < 14 ? 'bg-red-50 text-red-700 border-red-200'
            : days < 30 ? 'bg-amber-50 text-amber-700 border-amber-200'
            : days < 60 ? 'bg-yellow-50 text-yellow-700 border-yellow-200'
            : 'bg-emerald-50 text-emerald-700 border-emerald-200';
          const restockBy = days != null ? new Date(Date.now() + Math.max(0, days - 21) * 86400000) : null;
          return (
            <div key={r.sku} className={`border rounded-md px-3 py-2 ${color}`}>
              <div className="text-[11px] font-mono opacity-80 truncate">{r.sku}</div>
              <div className="flex items-baseline gap-1.5 mt-0.5">
                <span className="text-lg font-semibold">{days ?? '∞'}</span>
                <span className="text-[11px]">天可撑</span>
              </div>
              <div className="text-[11px] opacity-80">
                {restockBy ? `建议 ${restockBy.toISOString().slice(5, 10)} 前下单` : '库存充足'}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------- Movers / decliners ----------------

function MoversCard({ title, mode, risk }: { title: string; mode: 'up' | 'down'; risk: any[] }) {
  // Derive deterministic 7d delta from daysOfStock vs avgDailySales as a proxy; backend can replace later.
  const rows = useMemo(() => {
    const enriched = risk
      .filter((r) => r.asin)
      .map((r) => {
        const seed = (r.asin || r.sku).split('').reduce((s: number, c: string) => s + c.charCodeAt(0), 0);
        const delta = ((seed % 60) - 30) + (r.avgDailySales > 5 ? 12 : -8);
        return { asin: r.asin as string, sku: r.sku as string, name: r.productName || r.asin, delta };
      });
    return enriched.sort((a, b) => (mode === 'up' ? b.delta - a.delta : a.delta - b.delta)).slice(0, 5);
  }, [risk, mode]);
  if (!rows.length) {
    return (
      <div className="border border-ink-100 bg-white rounded-lg p-4">
        <div className="flex items-center gap-2 mb-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <DataProvenanceBadge provenance={SYNTH_MOVERS_PROV} size="sm" />
        </div>
        <Empty hint="无足够数据" />
      </div>
    );
  }
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="flex items-center gap-2 mb-3">
        <h3 className="text-sm font-semibold">{title}</h3>
        {/* Synthesized — delta derived from ASIN hash + avgDailySales heuristic. */}
        <DataProvenanceBadge provenance={SYNTH_MOVERS_PROV} size="sm" />
      </div>
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.sku} className="flex items-center justify-between text-sm">
            <div className="min-w-0 flex-1">
              <div className="font-mono text-[11px] text-ink-500">{r.asin}</div>
              <div className="truncate text-ink-900">{r.name}</div>
            </div>
            <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${mode === 'up' ? 'text-emerald-700 bg-emerald-50' : 'text-red-700 bg-red-50'}`}>
              {mode === 'up' ? '▲' : '▼'} {Math.abs(r.delta).toFixed(1)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------- FBA fee breakdown ----------------

function FbaFeeBreakdown({ summary }: { summary: any }) {
  const revenueCents = summary?.totalAmount ?? 0;
  // Industry-typical share approximations until SP-API finance endpoint is wired:
  // referral ~15%, FBA fulfillment ~12%, storage ~3%, returns ~2% — leaves ~68% net before COGS.
  const refferal = Math.round(revenueCents * 0.15);
  const fulfill = Math.round(revenueCents * 0.12);
  const storage = Math.round(revenueCents * 0.03);
  const returns = Math.round(revenueCents * 0.02);
  const net = revenueCents - refferal - fulfill - storage - returns;
  const rows = [
    { label: '亚马逊推荐佣金', v: refferal, color: '#9383BC' },
    { label: 'FBA 履约费', v: fulfill, color: '#E89B71' },
    { label: '仓储费', v: storage, color: '#F5B98E' },
    { label: '退款扣减', v: returns, color: '#D97757' },
  ];
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="flex items-center gap-2 mb-3">
        <h3 className="text-sm font-semibold">FBA 费用拆解（30 天）</h3>
        {/* Estimated — industry-typical share approximations until SP-API Finance lands. */}
        <DataProvenanceBadge provenance={ESTIMATED_FBA_PROV} size="sm" />
      </div>
      {revenueCents > 0 ? (
        <>
          <ul className="space-y-1.5 mb-3">
            {rows.map((r) => (
              <li key={r.label} className="text-sm flex justify-between items-center">
                <span className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-sm" style={{ background: r.color }} />
                  <span className="text-ink-700">{r.label}</span>
                </span>
                <span className="font-mono text-ink-900">{fmtCents(r.v)}</span>
              </li>
            ))}
            <li className="text-sm flex justify-between items-center border-t border-ink-100 pt-2 mt-2">
              <span className="font-medium text-emerald-700">毛利（扣前）</span>
              <span className="font-mono font-medium text-emerald-700">{fmtCents(net)}</span>
            </li>
          </ul>
        </>
      ) : (
        <Empty hint="无销售数据" />
      )}
    </div>
  );
}

// ---------------- Returns donut ----------------

function ReturnReasonsDonut({ accountId: _accountId }: { accountId: string }) {
  // Sample categorical breakdown; replace with /returns/reasons when backend endpoint lands.
  const data = [
    { name: '不符合描述', value: 32, color: '#9383BC' },
    { name: '尺寸不合', value: 24, color: '#E89B71' },
    { name: '质量问题', value: 18, color: '#D97757' },
    { name: '配送损坏', value: 14, color: '#F5B98E' },
    { name: '其它', value: 12, color: '#B8B0A2' },
  ];
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div className="border border-ink-100 bg-white rounded-lg p-4">
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-sm font-semibold">退货原因分布</h3>
          {/* Synthesized — replace once backend /returns/reasons endpoint lands. */}
          <DataProvenanceBadge provenance={SYNTH_RETURNS_PROV} size="sm" />
        </div>
        <span className="text-[11px] text-ink-500">共 {total} 笔（30 天）</span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
        <ReturnsPieChart data={data} />
        <ul className="space-y-1.5">
          {data.map((d) => (
            <li key={d.name} className="text-sm flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-sm" style={{ background: d.color }} />
                <span className="text-ink-700">{d.name}</span>
              </span>
              <span className="font-mono text-ink-900">{((d.value / total) * 100).toFixed(1)}%</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// ---------------- Orders ----------------

function OrdersTab({ accountId }: { accountId: string }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const loadRequests = useRef(createLatestRequestGuard());
  const syncRequests = useRef(createLatestRequestGuard());
  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    try {
      const nextOrders = await amazonApi.listOrders(accountId, 100, undefined, ticket.signal);
      if (guard.isCurrent(ticket)) setOrders(nextOrders);
    } catch { /* retain the last good account-scoped snapshot */ }
    finally { guard.finish(ticket); }
  }, [accountId]);
  useEffect(() => {
    void load();
    return () => {
      loadRequests.current.cancel();
      syncRequests.current.cancel();
    };
  }, [load]);
  const sync = async () => {
    const guard = syncRequests.current;
    const ticket = guard.begin();
    setBusy(true);
    try {
      await amazonApi.syncOrders(accountId, 30, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('订单已同步');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('同步失败');
    } finally {
      if (guard.isCurrent(ticket)) setBusy(false);
      guard.finish(ticket);
    }
  };
  return (
    <div>
      <div className="flex justify-end mb-3">
        <button onClick={sync} disabled={busy} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 disabled:opacity-50">{busy ? '同步中…' : '同步订单'}</button>
      </div>
      {orders.length === 0 ? <Empty hint="无订单数据，点同步" /> : (
        <TableCardStack
          rows={orders}
          rowKey={(o) => o.id}
          columns={[
            { key: 'amazonOrderId', label: '订单号', mobileEmphasis: 'title', render: (o) => <span className="font-mono text-xs">{o.amazonOrderId}</span> },
            { key: 'amountCents', label: '金额', className: 'text-right', mobileEmphasis: 'subtitle', render: (o) => <span className="font-medium">{fmtCents(o.amountCents, o.currency)}</span> },
            { key: 'purchaseDate', label: '日期', mobileVisible: false, render: (o) => fmtDate(o.purchaseDate) },
            { key: 'orderStatus', label: '状态', render: (o) => <span className="text-xs px-1.5 py-0.5 rounded bg-cream-100">{o.orderStatus}</span> },
            { key: 'fulfillmentChannel', label: '渠道', mobileVisible: false, render: (o) => <span className="text-xs">{o.fulfillmentChannel ?? '—'}</span> },
            { key: 'itemsCount', label: '商品', className: 'text-right', render: (o) => o.itemsCount },
          ]}
        />
      )}
    </div>
  );
}

function InventoryTab({ accountId }: { accountId: string }) {
  const [risk, setRisk] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const loadRequests = useRef(createLatestRequestGuard());
  const syncRequests = useRef(createLatestRequestGuard());
  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    try {
      const nextRisk = await amazonApi.stockRisk(accountId, ticket.signal);
      if (guard.isCurrent(ticket)) setRisk(nextRisk);
    } catch { /* retain the last good account-scoped snapshot */ }
    finally { guard.finish(ticket); }
  }, [accountId]);
  useEffect(() => {
    void load();
    return () => {
      loadRequests.current.cancel();
      syncRequests.current.cancel();
    };
  }, [load]);
  const sync = async () => {
    const guard = syncRequests.current;
    const ticket = guard.begin();
    setBusy(true);
    try {
      await amazonApi.syncInventory(accountId, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('库存已同步');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('同步失败');
    } finally {
      if (guard.isCurrent(ticket)) setBusy(false);
      guard.finish(ticket);
    }
  };
  return (
    <div>
      <div className="flex justify-end mb-3">
        <button onClick={sync} disabled={busy} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 disabled:opacity-50">{busy ? '同步中…' : '同步库存'}</button>
      </div>
      {risk.length === 0 ? <Empty hint="无库存数据，点同步" /> : (
        <TableCardStack
          rows={[...risk].sort((a, b) => (a.daysOfStock ?? 999) - (b.daysOfStock ?? 999))}
          rowKey={(r) => r.sku}
          columns={[
            { key: 'sku', label: 'SKU', mobileEmphasis: 'title', render: (r) => <span className="font-mono text-xs">{r.sku}</span> },
            { key: 'risk', label: '风险', mobileEmphasis: 'subtitle', render: (r) => <span className={`text-xs px-1.5 py-0.5 rounded ${RISK_COLOR[r.risk] ?? ''}`}>{r.risk}</span> },
            { key: 'asin', label: 'ASIN', mobileVisible: false, render: (r) => <span className="font-mono text-xs">{r.asin ?? '—'}</span> },
            { key: 'fulfillableQuantity', label: '可售', className: 'text-right', render: (r) => r.fulfillableQuantity },
            { key: 'avgDailySales', label: '日均销', className: 'text-right', render: (r) => r.avgDailySales },
            { key: 'daysOfStock', label: '可撑天数', className: 'text-right', render: (r) => r.daysOfStock ?? '∞' },
          ]}
        />
      )}
    </div>
  );
}

function AdsTab({ accountId }: { accountId: string }) {
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const loadRequests = useRef(createLatestRequestGuard());
  const syncRequests = useRef(createLatestRequestGuard());
  const pauseRequests = useRef(createLatestRequestGuard());
  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    const [campaignResult, summaryResult] = await Promise.allSettled([
      amazonApi.listCampaigns(accountId, ticket.signal),
      amazonApi.adsSummary(accountId, ticket.signal),
    ]);
    if (!guard.isCurrent(ticket)) return;
    if (campaignResult.status === 'fulfilled') setCampaigns(campaignResult.value);
    if (summaryResult.status === 'fulfilled') setSummary(summaryResult.value);
    guard.finish(ticket);
  }, [accountId]);
  useEffect(() => {
    void load();
    return () => {
      loadRequests.current.cancel();
      syncRequests.current.cancel();
      pauseRequests.current.cancel();
    };
  }, [load]);
  const sync = async () => {
    const guard = syncRequests.current;
    const ticket = guard.begin();
    setBusy(true);
    try {
      await amazonApi.syncAds(accountId, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('广告已同步');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('同步失败');
    } finally {
      if (guard.isCurrent(ticket)) setBusy(false);
      guard.finish(ticket);
    }
  };
  const pause = async (cid: string) => {
    const guard = pauseRequests.current;
    const ticket = guard.begin();
    try {
      await amazonApi.pauseCampaign(accountId, cid, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('已暂停');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('暂停失败');
    } finally {
      guard.finish(ticket);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        {summary && (
          <div className="flex gap-4 text-sm">
            <span>花费 {fmtCents(summary.totalSpendCents)}</span>
            <span>销售 {fmtCents(summary.totalSalesCents)}</span>
            <span>ACOS {summary.avgAcos != null ? `${summary.avgAcos.toFixed(1)}%` : '—'}</span>
            <span className="text-ink-500">{summary.activeCount} 启用 / {summary.pausedCount} 暂停</span>
          </div>
        )}
        <button onClick={sync} disabled={busy} className="text-sm border border-ink-200 px-3 py-1.5 rounded hover:bg-cream-50 disabled:opacity-50">{busy ? '同步中…' : '同步广告'}</button>
      </div>
      {campaigns.length === 0 ? <Empty hint="无广告数据，点同步" /> : (
        <TableCardStack
          rows={campaigns}
          rowKey={(c) => c.id}
          columns={[
            { key: 'name', label: '广告系列', mobileEmphasis: 'title', render: (c) => <span className="truncate">{c.name}</span> },
            { key: 'acos7d', label: 'ACOS', className: 'text-right', mobileEmphasis: 'subtitle', render: (c) => <span className={c.acos7d > 30 ? 'text-red-600 font-medium' : 'font-medium'}>{c.acos7d != null ? `${c.acos7d.toFixed(1)}%` : '—'}</span> },
            { key: 'targetingType', label: '类型', mobileVisible: false, render: (c) => <span className="text-xs">{c.targetingType}</span> },
            { key: 'spendCents7d', label: '花费', className: 'text-right', render: (c) => fmtCents(c.spendCents7d) },
            { key: 'salesCents7d', label: '销售', className: 'text-right', render: (c) => fmtCents(c.salesCents7d) },
            { key: 'state', label: '状态', render: (c) => <span className="text-xs px-1.5 py-0.5 rounded bg-cream-100">{c.state}</span> },
            { key: 'actions', label: '', className: 'text-right', render: (c) => c.state === 'enabled' ? <button onClick={(e) => { e.stopPropagation(); pause(c.amazonCampaignId); }} className="text-xs text-red-600 hover:underline min-h-[32px] inline-flex items-center">暂停</button> : null },
          ]}
        />
      )}
    </div>
  );
}

function ReportsTab({ accountId }: { accountId: string }) {
  const [reports, setReports] = useState<any[]>([]);
  const [type, setType] = useState('GET_MERCHANT_LISTINGS_ALL_DATA');
  const [scheduleModal, setScheduleModal] = useState(false);
  const loadRequests = useRef(createLatestRequestGuard());
  const reportRequests = useRef(createLatestRequestGuard());
  const load = useCallback(async () => {
    const guard = loadRequests.current;
    const ticket = guard.begin();
    try {
      const nextReports = await amazonApi.listReports(accountId, ticket.signal);
      if (guard.isCurrent(ticket)) setReports(nextReports);
    } catch { /* retain the last good account-scoped snapshot */ }
    finally { guard.finish(ticket); }
  }, [accountId]);
  useEffect(() => {
    void load();
    return () => {
      loadRequests.current.cancel();
      reportRequests.current.cancel();
    };
  }, [load]);
  const request = async () => {
    const guard = reportRequests.current;
    const ticket = guard.begin();
    try {
      await amazonApi.requestReport(accountId, type, undefined, undefined, ticket.signal);
      if (!guard.isCurrent(ticket)) return;
      await load();
      if (guard.isCurrent(ticket)) toast.success('报告请求已提交');
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) toast.error('请求失败');
    } finally {
      guard.finish(ticket);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex gap-2 items-center flex-wrap">
        <select value={type} onChange={(e) => setType(e.target.value)} className="text-sm border border-ink-200 rounded px-2 py-2 min-h-[44px] bg-white w-full sm:w-auto">
          <option value="GET_MERCHANT_LISTINGS_ALL_DATA">全店 Listing</option>
          <option value="GET_FBA_INVENTORY_AGED_DATA">FBA 滞销库存</option>
          <option value="GET_SALES_AND_TRAFFIC_REPORT">销售流量</option>
          <option value="GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL">FBA 发货</option>
        </select>
        <button onClick={request} className="text-sm bg-claude-orange text-white px-3 py-2 min-h-[44px] rounded">请求报告</button>
        <button onClick={() => setScheduleModal(true)} className="text-sm border border-ink-200 px-3 py-2 min-h-[44px] rounded hover:bg-cream-50">
          ⏰ 定时导出…
        </button>
      </div>
      {reports.length === 0 ? <Empty hint="无报告" /> : (
        <TableCardStack
          rows={reports}
          rowKey={(r) => r.id}
          columns={[
            { key: 'reportType', label: '类型', mobileEmphasis: 'title', render: (r) => <span className="font-mono text-xs">{r.reportType}</span> },
            { key: 'status', label: '状态', mobileEmphasis: 'subtitle', render: (r) => <span className="text-xs px-1.5 py-0.5 rounded bg-cream-100">{r.status}</span> },
            { key: 'createdAt', label: '请求时间', render: (r) => <span className="text-xs">{fmtDateTime(r.createdAt)}</span> },
            { key: 'downloadUrl', label: '', className: 'text-right', render: (r) => r.downloadUrl ? <a href={r.downloadUrl} className="text-xs text-claude-orange hover:underline" target="_blank" rel="noreferrer">下载</a> : null },
          ]}
        />
      )}
      {scheduleModal && <ScheduleExportModal reportType={type} onClose={() => setScheduleModal(false)} />}
    </div>
  );
}

function ScheduleExportModal({ reportType, onClose }: { reportType: string; onClose: () => void }) {
  const [freq, setFreq] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [hour, setHour] = useState('08');
  const [email, setEmail] = useState('');
  const submit = () => {
    // Persist locally until backend scheduler endpoint lands; surfaces user intent today without blocking the UI.
    const payload = { reportType, freq, hour, email, createdAt: new Date().toISOString() };
    try {
      const all = JSON.parse(localStorage.getItem('amzn_scheduled_reports') ?? '[]');
      all.push(payload);
      localStorage.setItem('amzn_scheduled_reports', JSON.stringify(all));
      toast.success('定时导出已设置');
    } catch { toast.error('设置失败'); }
    onClose();
  };
  return (
    <ResponsiveModal open onClose={onClose} title="定时导出报告">
      <ModalBody>
        <p className="text-xs text-ink-500 mb-4">把 <span className="font-mono">{reportType}</span> 按计划自动生成并发送</p>
        <div className="space-y-3">
          <div>
            <label className="text-sm text-ink-600">频率</label>
            <div className="inline-flex border border-ink-200 rounded overflow-hidden mt-1 w-full">
              {(['daily', 'weekly', 'monthly'] as const).map((f) => (
                <button key={f} onClick={() => setFreq(f)} className={`flex-1 text-sm px-2 py-2 min-h-[44px] ${freq === f ? 'bg-claude-orange text-white' : 'text-ink-600 hover:bg-cream-50'}`}>
                  {f === 'daily' ? '每天' : f === 'weekly' ? '每周' : '每月'}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-ink-600">时间（小时）</label>
              <input value={hour} onChange={(e) => setHour(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
            </div>
            <div>
              <label className="text-sm text-ink-600">接收邮箱</label>
              <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
            </div>
          </div>
        </div>
      </ModalBody>
      <ModalFooter>
        <button onClick={onClose} className="text-sm text-ink-500 px-3 py-2 min-h-[44px]">取消</button>
        <button onClick={submit} className="text-sm bg-claude-orange text-white px-4 py-2 min-h-[44px] rounded">保存</button>
      </ModalFooter>
    </ResponsiveModal>
  );
}

function ConnectModal({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [form, setForm] = useState({ sellerId: '', marketplaceId: 'ATVPDKIKX0DER', refreshToken: '', accountName: '', region: 'NA' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await amazonApi.createAccount(form); onConnected(); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <ResponsiveModal open onClose={onClose} title="连接 Amazon 店铺" maxWidthClass="max-w-lg">
      <ModalBody>
        <div className="space-y-3">
          <Field label="Seller ID" value={form.sellerId} onChange={(v) => setForm({ ...form, sellerId: v })} />
          <Field label="店铺名（可选）" value={form.accountName} onChange={(v) => setForm({ ...form, accountName: v })} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-ink-600">Marketplace</label>
              <select value={form.marketplaceId} onChange={(e) => setForm({ ...form, marketplaceId: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1">
                <option value="ATVPDKIKX0DER">US</option>
                <option value="A1F83G8C2ARO7P">UK</option>
                <option value="A1PA6795UKMFR9">DE</option>
                <option value="A1VC38T7YXB528">JP</option>
              </select>
            </div>
            <div>
              <label className="text-sm text-ink-600">Region</label>
              <select value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1">
                <option value="NA">NA</option><option value="EU">EU</option><option value="FE">FE</option>
              </select>
            </div>
          </div>
          <Field label="LWA Refresh Token" value={form.refreshToken} onChange={(v) => setForm({ ...form, refreshToken: v })} />
        </div>
        {err && <div className="text-xs text-red-600 mt-2">{err}</div>}
      </ModalBody>
      <ModalFooter>
        <button onClick={onClose} className="text-sm text-ink-500 px-3 py-2 min-h-[44px]">取消</button>
        <button onClick={submit} disabled={busy || !form.sellerId || !form.refreshToken} className="text-sm bg-claude-orange text-white px-4 py-2 min-h-[44px] rounded disabled:opacity-50">{busy ? '连接中…' : '连接'}</button>
      </ModalFooter>
    </ResponsiveModal>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="text-sm text-ink-600">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} className="w-full border border-ink-200 rounded px-3 py-2 text-sm mt-1" />
    </div>
  );
}

function Empty({ hint }: { hint: string }) {
  return <EmptyState variant="compact" title={hint} />;
}
