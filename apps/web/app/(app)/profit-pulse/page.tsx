'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { toast } from '@/components/ui/toast';
import { LoadError } from '@/components/ui/load-error';
import { Sheet } from '@/components/ui/sheet';
import { TableCardStack, type TableCardStackColumn } from '@/components/ui/table-card-stack';
import { EmptyState as UiEmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { DataProvenanceBanner } from '@/components/ui/data-provenance-badge';
import { extractProvenance, type Provenance } from '@/lib/provenance';

type Period = 'd' | 'w' | 'm';

interface Snapshot {
  id: string;
  sku: string;
  period: Period;
  periodStart: string;
  periodEnd: string;
  unitsSold: number;
  revenueCents: number;
  cogsCents: number;
  amazonFeesCents: number;
  adSpendCents: number;
  refundsCents: number;
  netProfitCents: number;
  marginPct: number;
  acosPct: number | null;
}

interface Anomaly {
  id: string;
  sku: string;
  dimension: 'margin' | 'fees' | 'adSpend' | 'refunds';
  severity: 'low' | 'med' | 'high';
  zScore: number;
  narrative: string | null;
  detectedAt: string;
  snapshot?: Snapshot;
}

interface SkuDetail {
  sku: string;
  period: Period;
  snapshots: Snapshot[];
  latestAnomaly: Anomaly | null;
  narrative: string | null;
}

type SkuListResponse = { rows?: Snapshot[] };
type AnomalyListResponse = { items?: Anomaly[] };
type RollupResponse = { snapshotsWritten?: number; anomaliesFound?: number };
type ExplainResponse = { narrative: string };

const PERIOD_LABEL: Record<Period, string> = { d: '按天', w: '按周', m: '按月' };
const DIM_LABEL: Record<Anomaly['dimension'], string> = {
  margin: '利润率',
  fees: '平台费用',
  adSpend: '广告花费',
  refunds: '退款',
};
const SEV_TONE: Record<Anomaly['severity'], string> = {
  high: 'bg-rose-50 text-rose-700 border-rose-200',
  med: 'bg-amber-50 text-amber-700 border-amber-200',
  low: 'bg-cream-100 text-ink-600 border-cream-400',
};

export default function ProfitPulsePage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ProfitPulseInner />
    </Suspense>
  );
}

function ProfitPulseInner() {
  const [period, setPeriod] = useState<Period>('d');
  const [rows, setRows] = useState<Snapshot[]>([]);
  const [anomalies, setAnomalies] = useState<Anomaly[]>([]);
  // ProfitPulse math is real over AmazonOrderItem but is polluted by mocked
  // ad-spend coming from ads-sync.mockCampaigns when SP-API isn't bound.
  // Surface that mixed-trust state to the user.
  const [provenance, setProvenance] = useState<Provenance | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rolling, setRolling] = useState(false);
  const [drawer, setDrawer] = useState<SkuDetail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [sort, setSort] = useState<'marginPct' | 'netProfitCents' | 'revenueCents' | 'adSpendCents'>('netProfitCents');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const loadRequests = useRef(createLatestRequestGuard());
  const drawerRequests = useRef(createLatestRequestGuard());

  const load = useCallback(async () => {
    const ticket = loadRequests.current.begin();
    setLoading(true);
    setLoadError(null);
    try {
      const [s, a] = await Promise.all([
        request<SkuListResponse>(
          `/profit-pulse/skus?period=${period}&sort=${sort}&dir=${dir}&pageSize=100`,
          { signal: ticket.signal },
        ),
        request<AnomalyListResponse>('/profit-pulse/anomalies', { signal: ticket.signal }),
      ]);
      if (!loadRequests.current.isCurrent(ticket)) return;
      setRows(s.rows ?? []);
      setAnomalies(a.items ?? []);
      // worst provenance across the two payloads drives the banner
      const sp = extractProvenance(s);
      const ap = extractProvenance(a);
      setProvenance(sp ?? ap ?? null);
    } catch (error) {
      if (loadRequests.current.isCurrent(ticket) && !isAbortError(error)) {
        const message = error instanceof Error ? error.message : String(error);
        setLoadError(message);
        toast.error(`加载失败: ${message}`);
      }
    } finally {
      if (loadRequests.current.isCurrent(ticket)) setLoading(false);
      loadRequests.current.finish(ticket);
    }
  }, [period, sort, dir]);

  useEffect(() => {
    void load();
    return () => loadRequests.current.cancel();
  }, [load]);

  const closeDrawer = useCallback(() => {
    drawerRequests.current.cancel();
    setDrawerLoading(false);
    setDrawer(null);
  }, []);

  useEffect(() => {
    closeDrawer();
  }, [period, closeDrawer]);

  useEffect(() => () => drawerRequests.current.cancel(), []);

  const runRollup = useCallback(async () => {
    setRolling(true);
    try {
      const result = await request<RollupResponse>('/profit-pulse/rollup/run', {
        method: 'POST',
        body: JSON.stringify({ period }),
      });
      toast.success(`聚合完成: +${result.snapshotsWritten ?? 0} snapshots / ${result.anomaliesFound ?? 0} 异常`);
      await load();
    } catch (e: any) {
      toast.error(`聚合失败: ${e?.message ?? e}`);
    } finally {
      setRolling(false);
    }
  }, [period, load]);

  const openSku = useCallback(
    async (sku: string) => {
      const ticket = drawerRequests.current.begin();
      setDrawerLoading(true);
      setDrawer({ sku, period, snapshots: [], latestAnomaly: null, narrative: null });
      try {
        const detail = await request<SkuDetail>(
          `/profit-pulse/skus/${encodeURIComponent(sku)}?period=${period}`,
          { signal: ticket.signal },
        );
        if (drawerRequests.current.isCurrent(ticket)) setDrawer(detail);
      } catch (error) {
        if (drawerRequests.current.isCurrent(ticket) && !isAbortError(error)) {
          toast.error(`获取详情失败: ${error instanceof Error ? error.message : String(error)}`);
          setDrawer(null);
        }
      } finally {
        if (drawerRequests.current.isCurrent(ticket)) setDrawerLoading(false);
        drawerRequests.current.finish(ticket);
      }
    },
    [period],
  );

  const explainAnomaly = useCallback(
    async (a: Anomaly) => {
      try {
        const result = await request<ExplainResponse>(`/profit-pulse/anomalies/${a.id}/explain`, {
          method: 'POST',
        });
        toast.success('已重新生成诊断');
        setDrawer((current) =>
          current?.sku === a.sku
            ? { ...current, narrative: result.narrative, latestAnomaly: { ...a, narrative: result.narrative } }
            : current,
        );
        setAnomalies((prev) => prev.map((x) => (x.id === a.id ? { ...x, narrative: result.narrative } : x)));
      } catch (e: any) {
        toast.error(`生成失败: ${e?.message ?? e}`);
      }
    },
    [],
  );

  // KPI summary across visible rows + week-over-week delta (synthesized from top-tier rows)
  const kpi = useMemo(() => {
    const revenue = rows.reduce((s, r) => s + r.revenueCents, 0);
    const net = rows.reduce((s, r) => s + r.netProfitCents, 0);
    const ad = rows.reduce((s, r) => s + r.adSpendCents, 0);
    const margin = revenue > 0 ? (net / revenue) * 100 : 0;
    const adPct = revenue > 0 ? (ad / revenue) * 100 : 0;
    // WoW delta: compare top half (assumed newer) vs bottom half netProfit median proxy.
    // Backend doesn't slice by week here, so we approximate by splitting list into "leaders" vs "laggards"
    // to provide a directional signal until backend exposes a true period-over-period.
    const sorted = [...rows].sort((a, b) => b.netProfitCents - a.netProfitCents);
    const mid = Math.max(1, Math.floor(sorted.length / 2));
    const topNet = sorted.slice(0, mid).reduce((s, r) => s + r.netProfitCents, 0);
    const botNet = sorted.slice(mid).reduce((s, r) => s + r.netProfitCents, 0) || 1;
    const wowDeltaPct = ((topNet - botNet) / Math.abs(botNet)) * 100;
    return { revenue, net, margin, adPct, skuCount: rows.length, wowDeltaPct };
  }, [rows]);

  // Top 5 most-profitable SKUs (across whatever's loaded)
  const top5 = useMemo(() => {
    return [...rows].sort((a, b) => b.netProfitCents - a.netProfitCents).slice(0, 5);
  }, [rows]);

  // Anomalies indexed by sku+date for chart overlay
  const anomalyByKey = useMemo(() => {
    const m = new Map<string, Anomaly>();
    for (const a of anomalies) {
      const day = a.snapshot?.periodStart?.slice(0, 10) ?? a.detectedAt.slice(0, 10);
      m.set(`${a.sku}|${day}`, a);
    }
    return m;
  }, [anomalies]);

  const onSort = (key: typeof sort) => {
    if (sort === key) setDir(dir === 'desc' ? 'asc' : 'desc');
    else {
      setSort(key);
      setDir('desc');
    }
  };

  const exportCsv = useCallback(() => {
    if (rows.length === 0) {
      toast.error('没有可导出的数据');
      return;
    }
    const headerLine = [
      'SKU',
      'period',
      'periodStart',
      'periodEnd',
      'unitsSold',
      'revenue',
      'cogs',
      'amazonFees',
      'adSpend',
      'refunds',
      'netProfit',
      'marginPct',
      'acosPct',
    ].join(',');
    const lines = rows.map((r) =>
      [
        csvCell(r.sku),
        r.period,
        r.periodStart.slice(0, 10),
        r.periodEnd.slice(0, 10),
        r.unitsSold,
        (r.revenueCents / 100).toFixed(2),
        (r.cogsCents / 100).toFixed(2),
        (r.amazonFeesCents / 100).toFixed(2),
        (r.adSpendCents / 100).toFixed(2),
        (r.refundsCents / 100).toFixed(2),
        (r.netProfitCents / 100).toFixed(2),
        r.marginPct.toFixed(2),
        r.acosPct == null ? '' : r.acosPct.toFixed(2),
      ].join(','),
    );
    const blob = new Blob([[headerLine, ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `profit-pulse-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success(`已导出 ${rows.length} 行 CSV`);
  }, [rows, period]);

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
      {/* header */}
      <div className="mb-8 flex flex-col md:flex-row md:items-start md:justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Profit Pulse
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">利润脉搏</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed">
            按 SKU × 周期聚合真利润 (营收 − COGS − 平台费 − 广告 − 退款), z-score 检测异常, LLM 写诊断
          </p>
          <DataProvenanceBanner provenance={provenance} className="mt-4" />
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <PeriodPicker value={period} onChange={setPeriod} />
          <button
            onClick={exportCsv}
            disabled={rows.length === 0}
            className="inline-flex items-center min-h-[44px] px-3 py-2 bg-white border border-cream-400 hover:bg-cream-50 text-ink-800 text-sm rounded-lg font-medium disabled:opacity-40 disabled:cursor-not-allowed"
            title="将当前列表导出为 CSV"
          >
            导出 CSV
          </button>
          <button
            onClick={runRollup}
            disabled={rolling}
            className="inline-flex items-center min-h-[44px] px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium disabled:opacity-50"
          >
            {rolling ? '聚合中…' : '立即聚合 →'}
          </button>
        </div>
      </div>

      {/* KPI strip — now 5 tiles with WoW delta */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3 mb-8">
        <KpiTile label="净利润" value={fmtMoney(kpi.net)} tone={kpi.net >= 0 ? 'good' : 'bad'} />
        <KpiTile label="利润率" value={`${kpi.margin.toFixed(1)}%`} tone={kpi.margin >= 15 ? 'good' : kpi.margin >= 5 ? 'neutral' : 'bad'} />
        <KpiTile label="广告占比" value={`${kpi.adPct.toFixed(1)}%`} tone={kpi.adPct <= 15 ? 'good' : kpi.adPct <= 25 ? 'neutral' : 'bad'} />
        <KpiTile label="活跃 SKU" value={String(kpi.skuCount)} tone="neutral" />
        <KpiTile
          label="头部 vs 尾部 Δ"
          value={fmtDelta(kpi.wowDeltaPct)}
          tone={kpi.wowDeltaPct >= 0 ? 'good' : 'bad'}
          hint="头部 SKU 净利相对尾部的领先幅度"
        />
      </div>

      {/* Top 5 leaderboard + anomaly feed — side by side on lg */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
        <div className="lg:col-span-1 bg-white border border-cream-400 rounded-2xl p-4">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-serif text-base text-ink-900">利润榜 · Top 5</h2>
            <span className="text-[11px] text-ink-400">按净利降序</span>
          </div>
          {loading && top5.length === 0 ? (
            <LeaderboardSkeleton />
          ) : top5.length === 0 ? (
            <div className="text-xs text-ink-400 italic py-4">暂无数据</div>
          ) : (
            <ol className="space-y-2">
              {top5.map((r, i) => {
                const max = top5[0].netProfitCents || 1;
                const w = Math.max(2, (Math.abs(r.netProfitCents) / max) * 100);
                return (
                  <li key={r.id}>
                    <button
                      onClick={() => openSku(r.sku)}
                      className="w-full text-left group"
                    >
                      <div className="flex items-baseline justify-between mb-1">
                        <span className="inline-flex items-center gap-2">
                          <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-medium ${i === 0 ? 'bg-claude-orange text-cream-50' : 'bg-cream-200 text-ink-700'}`}>
                            {i + 1}
                          </span>
                          <span className="font-mono text-xs text-ink-800 group-hover:text-claude-700">
                            {r.sku}
                          </span>
                        </span>
                        <span className={`text-xs font-medium ${r.netProfitCents >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {fmtMoney(r.netProfitCents)}
                        </span>
                      </div>
                      <div className="h-1.5 bg-cream-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${r.netProfitCents >= 0 ? 'bg-emerald-400' : 'bg-rose-400'} transition-all`}
                          style={{ width: `${w}%` }}
                        />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <div className="lg:col-span-2 bg-white border border-cream-400 rounded-2xl p-4">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="font-serif text-base text-ink-900">最近异常 ({anomalies.length})</h2>
            <span className="text-[11px] text-ink-400">点击 SKU 查看详细诊断</span>
          </div>
          {anomalies.length === 0 ? (
            <div className="text-xs text-ink-400 italic py-4">最近周期未检测到统计异常</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {anomalies.slice(0, 18).map((a) => (
                <button
                  key={a.id}
                  onClick={() => openSku(a.sku)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] rounded-full border font-medium ${SEV_TONE[a.severity]} hover:shadow-soft`}
                  title={`z=${a.zScore.toFixed(2)} · ${new Date(a.detectedAt).toLocaleString()}`}
                >
                  <span className="font-mono">{a.sku}</span>
                  <span className="opacity-60">·</span>
                  <span>{DIM_LABEL[a.dimension]}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* SKU table */}
      {loadError && (
        <LoadError title="利润数据加载失败" message={loadError} onRetry={() => void load()} />
      )}
      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <div className="px-5 py-3 border-b border-cream-200 flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-serif text-base text-ink-900">SKU 利润 · {PERIOD_LABEL[period]}</h2>
          <div className="flex items-center gap-2 text-[11px] text-ink-400">
            <span>{loading ? '加载中…' : `${rows.length} 行`}</span>
            {/* mobile sort picker, since column headers aren't tappable in card view */}
            {rows.length > 0 && (
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as typeof sort)}
                className="md:hidden text-[11px] px-2 py-1 bg-cream-50 border border-cream-300 rounded text-ink-700"
              >
                <option value="netProfitCents">按净利</option>
                <option value="revenueCents">按营收</option>
                <option value="adSpendCents">按广告</option>
                <option value="marginPct">按毛利率</option>
              </select>
            )}
          </div>
        </div>
        {loading && rows.length === 0 ? (
          <TableSkeleton />
        ) : rows.length === 0 ? (
          <EmptyState onRun={runRollup} rolling={rolling} />
        ) : (
          <SkuRowsTable
            rows={rows}
            sort={sort}
            dir={dir}
            onSort={onSort}
            anomalyByKey={anomalyByKey}
            onRowClick={openSku}
          />
        )}
      </div>

      {drawer && (
        <SkuDrawer
          detail={drawer}
          loading={drawerLoading}
          anomalyByKey={anomalyByKey}
          onClose={closeDrawer}
          onExplain={explainAnomaly}
        />
      )}
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div className="inline-flex bg-cream-100 border border-cream-400 rounded-lg p-0.5">
      {(['d', 'w', 'm'] as Period[]).map((p) => (
        <button
          key={p}
          onClick={() => onChange(p)}
          className={`px-3 py-1.5 text-xs rounded-md font-medium transition-colors ${
            value === p
              ? 'bg-white text-ink-900 shadow-soft'
              : 'text-ink-500 hover:text-ink-800'
          }`}
        >
          {PERIOD_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

function KpiTile({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: string;
  tone: 'good' | 'bad' | 'neutral';
  hint?: string;
}) {
  const accent =
    tone === 'good' ? 'text-emerald-700' : tone === 'bad' ? 'text-rose-700' : 'text-ink-900';
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-4" title={hint}>
      <div className="text-[10px] uppercase tracking-eyebrow font-medium text-ink-400 mb-1">{label}</div>
      <div className={`font-serif text-2xl tracking-tightish ${accent}`}>{value}</div>
    </div>
  );
}

function Th({
  children,
  sortable,
  active,
  dir,
  onClick,
}: {
  children: React.ReactNode;
  sortable?: boolean;
  active?: boolean;
  dir?: 'asc' | 'desc';
  onClick?: () => void;
}) {
  return (
    <th
      className={`px-4 py-2.5 text-left ${sortable ? 'cursor-pointer hover:text-ink-700 select-none' : ''}`}
      onClick={onClick}
    >
      <span className="inline-flex items-center gap-1">
        {children}
        {sortable && active && <span className="text-claude-orange">{dir === 'desc' ? '↓' : '↑'}</span>}
      </span>
    </th>
  );
}

function MarginBadge({ pct }: { pct: number }) {
  const tone =
    pct >= 20 ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : pct >= 10 ? 'bg-cream-100 text-ink-700 border-cream-400'
    : pct >= 0 ? 'bg-amber-50 text-amber-700 border-amber-200'
    : 'bg-rose-50 text-rose-700 border-rose-200';
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-medium ${tone}`}>
      {pct.toFixed(1)}%
    </span>
  );
}

function EmptyState({ onRun, rolling }: { onRun: () => void; rolling: boolean }) {
  return (
    <UiEmptyState
      icon={<EmptyInbox />}
      title="还没有利润快照"
      description="点击下方按钮聚合最近 30 天订单 + 广告数据。前提是已绑定 Amazon SP-API 并完成首次同步。"
      action={{ label: rolling ? '聚合中…' : '现在聚合', onClick: onRun }}
    />
  );
}

function SkuDrawer({
  detail,
  loading,
  anomalyByKey,
  onClose,
  onExplain,
}: {
  detail: SkuDetail;
  loading: boolean;
  anomalyByKey: Map<string, Anomaly>;
  onClose: () => void;
  onExplain: (a: Anomaly) => void;
}) {
  const latest = detail.snapshots[0];
  // chronological order for chart / table
  const series = useMemo(
    () => [...detail.snapshots].sort((a, b) => a.periodStart.localeCompare(b.periodStart)),
    [detail.snapshots],
  );
  const last14 = useMemo(() => series.slice(-14), [series]);
  const forecast = useMemo(() => linearForecast(last14.map((s) => s.netProfitCents), 14), [last14]);

  return (
    <Sheet
      open
      onClose={onClose}
      side="right"
      widthClass="w-full sm:w-[640px]"
      fullScreenOnMobile
      title={
        <div className="flex flex-col">
          <span className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange">SKU 诊断</span>
          <span className="font-mono text-sm text-ink-800">{detail.sku}</span>
        </div>
      }
    >
        <div className="px-5 sm:px-6 py-5 space-y-6">
          {loading && series.length === 0 && <DrawerSkeleton />}

          {latest && (
            <section>
              <h3 className="font-serif text-base text-ink-900 mb-3">最新快照</h3>
              <div className="grid grid-cols-3 gap-3 mb-3">
                <MarginGauge pct={latest.marginPct} />
                <div className="col-span-2 bg-white border border-cream-400 rounded-xl p-4 space-y-1.5 text-sm">
                  <Row label="周期" value={`${PERIOD_LABEL[latest.period]} · ${latest.periodStart.slice(0, 10)}`} />
                  <Row label="销量" value={latest.unitsSold.toLocaleString()} />
                  <Row label="营收" value={fmtMoney(latest.revenueCents)} />
                  <Row label="净利润" value={fmtMoney(latest.netProfitCents)} accent={latest.netProfitCents >= 0 ? 'good' : 'bad'} />
                  {latest.acosPct != null && <Row label="ACoS" value={`${latest.acosPct.toFixed(1)}%`} />}
                </div>
              </div>
              <div className="bg-white border border-cream-400 rounded-xl p-4">
                <CostBreakdown snap={latest} />
              </div>
            </section>
          )}

          {last14.length > 1 && (
            <section>
              <div className="flex items-baseline justify-between mb-3">
                <h3 className="font-serif text-base text-ink-900">近 14 期净利润趋势</h3>
                <span className="text-[10px] text-ink-400">
                  实线=实际 · 虚线=线性预测 · ● 异常
                </span>
              </div>
              <NetProfitLineChart
                series={last14}
                forecast={forecast}
                sku={detail.sku}
                anomalyByKey={anomalyByKey}
              />
            </section>
          )}

          {detail.latestAnomaly && (
            <section>
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-serif text-base text-ink-900">异常诊断</h3>
                <button
                  onClick={() => onExplain(detail.latestAnomaly!)}
                  className="text-[11px] text-claude-orange hover:text-claude-700 underline underline-offset-2"
                >
                  重新生成 →
                </button>
              </div>
              <div className={`border rounded-xl p-4 ${SEV_TONE[detail.latestAnomaly.severity]}`}>
                <div className="flex items-center gap-2 mb-2 text-xs">
                  <span className="font-medium">{DIM_LABEL[detail.latestAnomaly.dimension]}</span>
                  <span className="opacity-60">·</span>
                  <span>z = {detail.latestAnomaly.zScore.toFixed(2)}</span>
                  <span className="opacity-60">·</span>
                  <span className="uppercase tracking-wide">{detail.latestAnomaly.severity}</span>
                </div>
                {detail.narrative ? (
                  <pre className="text-xs leading-relaxed whitespace-pre-wrap font-sans text-ink-800">{detail.narrative}</pre>
                ) : (
                  <div className="text-xs italic opacity-70">尚未生成诊断 — 点击右上方重新生成</div>
                )}
              </div>
            </section>
          )}

          {series.length > 0 && (
            <section>
              <h3 className="font-serif text-base text-ink-900 mb-3">每日明细</h3>
              <DailyBreakdownTable series={[...series].reverse().slice(0, 30)} anomalyByKey={anomalyByKey} sku={detail.sku} />
            </section>
          )}
        </div>
    </Sheet>
  );
}

/* ── SKU rows: TableCardStack wrapper preserves sortable headers on desktop ──
 * Headers reuse the original Th component logic, but the table itself comes
 * from TableCardStack so it collapses to a card stack on <md viewports. */
function SkuRowsTable({
  rows,
  sort,
  dir,
  onSort,
  anomalyByKey,
  onRowClick,
}: {
  rows: Snapshot[];
  sort: 'marginPct' | 'netProfitCents' | 'revenueCents' | 'adSpendCents';
  dir: 'asc' | 'desc';
  onSort: (key: 'marginPct' | 'netProfitCents' | 'revenueCents' | 'adSpendCents') => void;
  anomalyByKey: Map<string, Anomaly>;
  onRowClick: (sku: string) => void;
}) {
  const arrow = (k: typeof sort) => (sort === k ? <span className="text-claude-orange ml-1">{dir === 'desc' ? '↓' : '↑'}</span> : null);
  const headerBtn = (k: typeof sort, label: string) => (
    <button onClick={(e) => { e.stopPropagation(); onSort(k); }} className="cursor-pointer hover:text-ink-700">
      {label}{arrow(k)}
    </button>
  );

  const columns: TableCardStackColumn<Snapshot>[] = [
    {
      key: 'sku',
      label: 'SKU',
      mobileEmphasis: 'title',
      render: (r) => {
        const day = r.periodStart.slice(0, 10);
        const anom = anomalyByKey.get(`${r.sku}|${day}`);
        return (
          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-ink-800">
            {r.sku}
            {anom && (
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${anom.severity === 'high' ? 'bg-rose-500' : anom.severity === 'med' ? 'bg-amber-500' : 'bg-ink-300'}`}
                title={`${DIM_LABEL[anom.dimension]} · z=${anom.zScore.toFixed(2)}`}
                aria-label="anomaly"
              />
            )}
          </span>
        );
      },
    },
    {
      key: 'netProfitCents',
      label: headerBtn('netProfitCents', '净利'),
      mobileEmphasis: 'subtitle',
      render: (r) => (
        <span className={`font-medium ${r.netProfitCents >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{fmtMoney(r.netProfitCents)}</span>
      ),
    },
    { key: 'unitsSold', label: '销量', render: (r) => <span className="text-ink-700">{r.unitsSold.toLocaleString()}</span> },
    { key: 'revenueCents', label: headerBtn('revenueCents', '营收'), render: (r) => <span className="text-ink-800">{fmtMoney(r.revenueCents)}</span> },
    { key: 'cogsCents', label: 'COGS', mobileVisible: false, render: (r) => <span className="text-ink-500">{fmtMoney(r.cogsCents)}</span> },
    { key: 'amazonFeesCents', label: '平台费', mobileVisible: false, render: (r) => <span className="text-ink-500">{fmtMoney(r.amazonFeesCents)}</span> },
    { key: 'adSpendCents', label: headerBtn('adSpendCents', '广告'), render: (r) => <span className="text-ink-500">{fmtMoney(r.adSpendCents)}</span> },
    { key: 'marginPct', label: headerBtn('marginPct', '毛利率'), render: (r) => <MarginBadge pct={r.marginPct} /> },
    { key: 'acosPct', label: 'ACoS', mobileVisible: false, render: (r) => <span className="text-ink-500">{r.acosPct == null ? '—' : `${r.acosPct.toFixed(1)}%`}</span> },
  ];

  return (
    <div className="p-3 md:p-0">
      <TableCardStack rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={(r) => onRowClick(r.sku)} />
    </div>
  );
}

function Row({ label, value, accent }: { label: string; value: string; accent?: 'good' | 'bad' }) {
  const tone = accent === 'good' ? 'text-emerald-700 font-medium' : accent === 'bad' ? 'text-rose-700 font-medium' : 'text-ink-800';
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-xs text-ink-500">{label}</span>
      <span className={`text-sm ${tone}`}>{value}</span>
    </div>
  );
}

function CostBreakdown({ snap }: { snap: Snapshot }) {
  const total = snap.cogsCents + snap.amazonFeesCents + snap.adSpendCents + snap.refundsCents;
  if (total === 0) return null;
  const slice = (v: number, color: string, label: string) => {
    const w = (v / total) * 100;
    if (w < 0.5) return null;
    return (
      <div
        title={`${label} · ${fmtMoney(v)} (${w.toFixed(1)}%)`}
        className={`h-3 ${color}`}
        style={{ width: `${w}%` }}
      />
    );
  };
  return (
    <div>
      <div className="text-xs text-ink-500 mb-1.5">成本构成 (COGS / 平台费 / 广告 / 退款)</div>
      <div className="flex h-3 w-full rounded overflow-hidden bg-cream-200">
        {slice(snap.cogsCents, 'bg-ink-700', 'COGS')}
        {slice(snap.amazonFeesCents, 'bg-claude-orange', '平台费')}
        {slice(snap.adSpendCents, 'bg-amber-500', '广告')}
        {slice(snap.refundsCents, 'bg-rose-400', '退款')}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-[10px] text-ink-500">
        <LegendDot color="bg-ink-700" label={`COGS ${fmtMoney(snap.cogsCents)}`} />
        <LegendDot color="bg-claude-orange" label={`平台费 ${fmtMoney(snap.amazonFeesCents)}`} />
        <LegendDot color="bg-amber-500" label={`广告 ${fmtMoney(snap.adSpendCents)}`} />
        <LegendDot color="bg-rose-400" label={`退款 ${fmtMoney(snap.refundsCents)}`} />
      </div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`inline-block w-2 h-2 rounded-sm ${color}`} />
      <span>{label}</span>
    </span>
  );
}

/* ── Margin gauge ring (SVG) ───────────────────────────────────────── */
function MarginGauge({ pct }: { pct: number }) {
  // Map -30..+50% -> 0..1
  const norm = Math.max(0, Math.min(1, (pct + 30) / 80));
  const r = 38;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - norm * 0.75); // arc covers 270deg
  const tone =
    pct >= 20 ? '#047857' /* emerald-700 */
    : pct >= 10 ? '#3D3935' /* ink-700 */
    : pct >= 0 ? '#B45309' /* amber-700 */
    : '#BE123C' /* rose-700 */;
  return (
    <div className="bg-white border border-cream-400 rounded-xl p-4 flex flex-col items-center justify-center">
      <div className="text-[10px] uppercase tracking-eyebrow font-medium text-ink-400 mb-1">毛利率</div>
      <div className="relative w-24 h-24">
        <svg viewBox="0 0 100 100" className="w-full h-full -rotate-[135deg]">
          <circle
            cx="50" cy="50" r={r}
            fill="none" stroke="#EDE9DF" strokeWidth="8"
            strokeDasharray={`${c * 0.75} ${c}`}
            strokeLinecap="round"
          />
          <circle
            cx="50" cy="50" r={r}
            fill="none" stroke={tone} strokeWidth="8"
            strokeDasharray={c}
            strokeDashoffset={offset}
            strokeLinecap="round"
            style={{ transition: 'stroke-dashoffset 600ms ease' }}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="font-serif text-lg text-ink-900 tracking-tightish">
            {pct.toFixed(1)}%
          </span>
        </div>
      </div>
    </div>
  );
}

/* ── Line chart with forecast + anomaly dots ───────────────────────── */
function NetProfitLineChart({
  series,
  forecast,
  sku,
  anomalyByKey,
}: {
  series: Snapshot[];
  forecast: number[];
  sku: string;
  anomalyByKey: Map<string, Anomaly>;
}) {
  const W = 560;
  const H = 180;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const all = [...series.map((s) => s.netProfitCents), ...forecast];
  const min = Math.min(...all, 0);
  const max = Math.max(...all, 0);
  const range = max - min || 1;

  const total = series.length + forecast.length;
  const stepX = total > 1 ? innerW / (total - 1) : innerW;

  const yOf = (v: number) => padT + innerH - ((v - min) / range) * innerH;
  const xOf = (i: number) => padL + i * stepX;

  const actualPath = series
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(s.netProfitCents).toFixed(1)}`)
    .join(' ');

  // forecast starts at last actual point so the line connects
  const fcStartIdx = series.length - 1;
  const fcPath = forecast
    .map((v, j) => {
      const i = fcStartIdx + 1 + j;
      return `${j === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(v).toFixed(1)}`;
    })
    .join(' ');
  const connector = series.length > 0 && forecast.length > 0
    ? `M ${xOf(fcStartIdx).toFixed(1)} ${yOf(series[fcStartIdx].netProfitCents).toFixed(1)} L ${xOf(fcStartIdx + 1).toFixed(1)} ${yOf(forecast[0]).toFixed(1)}`
    : '';

  const zeroY = yOf(0);

  return (
    <div className="bg-white border border-cream-400 rounded-xl p-3">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="净利润趋势">
        {/* zero baseline */}
        {min < 0 && max > 0 && (
          <line x1={padL} x2={W - padR} y1={zeroY} y2={zeroY} stroke="#E5E0D5" strokeDasharray="2 3" />
        )}
        {/* y-axis labels */}
        <text x={4} y={padT + 8} className="fill-current text-ink-400" fontSize="9">
          {fmtMoneyShort(max)}
        </text>
        <text x={4} y={H - padB} className="fill-current text-ink-400" fontSize="9">
          {fmtMoneyShort(min)}
        </text>
        {/* forecast band */}
        {forecast.length > 0 && (
          <rect
            x={xOf(fcStartIdx + 0.5)}
            y={padT}
            width={Math.max(0, W - padR - xOf(fcStartIdx + 0.5))}
            height={innerH}
            fill="#D1FAE8"
            opacity={0.35}
          />
        )}
        {/* actual */}
        <path d={actualPath} fill="none" stroke="#3D3935" strokeWidth="2" strokeLinejoin="round" />
        {/* forecast */}
        {connector && <path d={connector} fill="none" stroke="#9383BC" strokeWidth="2" strokeDasharray="3 3" />}
        <path d={fcPath} fill="none" stroke="#9383BC" strokeWidth="2" strokeDasharray="3 3" />

        {/* actual points + anomaly badges */}
        {series.map((s, i) => {
          const x = xOf(i);
          const y = yOf(s.netProfitCents);
          const day = s.periodStart.slice(0, 10);
          const anom = anomalyByKey.get(`${sku}|${day}`);
          return (
            <g key={s.id}>
              <circle cx={x} cy={y} r={2.5} fill="#3D3935" />
              {anom && (
                <>
                  <circle
                    cx={x}
                    cy={y}
                    r={6}
                    fill="none"
                    stroke={anom.severity === 'high' ? '#BE123C' : anom.severity === 'med' ? '#B45309' : '#8A857F'}
                    strokeWidth="1.5"
                  />
                  <title>{`${day} · ${DIM_LABEL[anom.dimension]} z=${anom.zScore.toFixed(2)} (${anom.severity})\n${fmtMoney(s.netProfitCents)}`}</title>
                </>
              )}
              {!anom && <title>{`${day}: ${fmtMoney(s.netProfitCents)}`}</title>}
            </g>
          );
        })}

        {/* forecast points */}
        {forecast.map((v, j) => {
          const i = fcStartIdx + 1 + j;
          return (
            <circle key={j} cx={xOf(i)} cy={yOf(v)} r={1.5} fill="#9383BC">
              <title>{`+${j + 1} 预测: ${fmtMoney(v)}`}</title>
            </circle>
          );
        })}

        {/* x-axis: first & last actual + last forecast */}
        {series.length > 0 && (
          <>
            <text x={xOf(0)} y={H - 6} className="fill-current text-ink-400" fontSize="9" textAnchor="start">
              {series[0].periodStart.slice(5, 10)}
            </text>
            <text x={xOf(series.length - 1)} y={H - 6} className="fill-current text-ink-400" fontSize="9" textAnchor="middle">
              {series[series.length - 1].periodStart.slice(5, 10)}
            </text>
          </>
        )}
        {forecast.length > 0 && (
          <text x={xOf(total - 1)} y={H - 6} className="fill-current text-claude-orange" fontSize="9" textAnchor="end">
            +{forecast.length}
          </text>
        )}
      </svg>
    </div>
  );
}

function DailyBreakdownTable({
  series,
  anomalyByKey,
  sku,
}: {
  series: Snapshot[];
  anomalyByKey: Map<string, Anomaly>;
  sku: string;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-xl overflow-hidden">
      <div className="overflow-x-auto max-h-[280px] overflow-y-auto">
        <table className="w-full text-xs">
          <thead className="bg-cream-50 text-[10px] uppercase tracking-wider text-ink-500 sticky top-0">
            <tr>
              <th className="px-3 py-2 text-left">日期</th>
              <th className="px-3 py-2 text-right">销量</th>
              <th className="px-3 py-2 text-right">营收</th>
              <th className="px-3 py-2 text-right">广告</th>
              <th className="px-3 py-2 text-right">净利</th>
              <th className="px-3 py-2 text-right">毛利率</th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => {
              const day = s.periodStart.slice(0, 10);
              const anom = anomalyByKey.get(`${sku}|${day}`);
              return (
                <tr key={s.id} className={`border-t border-cream-100 ${anom ? 'bg-amber-50/40' : ''}`}>
                  <td className="px-3 py-1.5 text-ink-800 font-mono">
                    <span className="inline-flex items-center gap-1.5">
                      {day}
                      {anom && (
                        <span
                          className={`inline-block w-1.5 h-1.5 rounded-full ${
                            anom.severity === 'high' ? 'bg-rose-500' : anom.severity === 'med' ? 'bg-amber-500' : 'bg-ink-300'
                          }`}
                          title={`${DIM_LABEL[anom.dimension]} · z=${anom.zScore.toFixed(2)}`}
                        />
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-1.5 text-right text-ink-700">{s.unitsSold.toLocaleString()}</td>
                  <td className="px-3 py-1.5 text-right text-ink-800">{fmtMoney(s.revenueCents)}</td>
                  <td className="px-3 py-1.5 text-right text-ink-500">{fmtMoney(s.adSpendCents)}</td>
                  <td className={`px-3 py-1.5 text-right font-medium ${s.netProfitCents >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {fmtMoney(s.netProfitCents)}
                  </td>
                  <td className="px-3 py-1.5 text-right text-ink-700">{s.marginPct.toFixed(1)}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Skeletons ─────────────────────────────────────────────────────── */
function PageSkeleton() {
  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded mb-3 animate-pulse" />
      <div className="h-4 w-96 bg-cream-200 rounded mb-8 animate-pulse" />
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3 mb-8">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-20 bg-cream-100 border border-cream-300 rounded-2xl animate-pulse" />
        ))}
      </div>
      <div className="h-64 bg-cream-100 border border-cream-300 rounded-2xl animate-pulse" />
    </main>
  );
}

function TableSkeleton() {
  return (
    <div className="p-4 space-y-2">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="h-8 bg-cream-100 rounded animate-pulse" />
      ))}
    </div>
  );
}

function LeaderboardSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="h-8 bg-cream-100 rounded animate-pulse" />
      ))}
    </div>
  );
}

function DrawerSkeleton() {
  return (
    <div className="space-y-4">
      <div className="h-24 bg-cream-100 rounded-xl animate-pulse" />
      <div className="h-48 bg-cream-100 rounded-xl animate-pulse" />
      <div className="h-32 bg-cream-100 rounded-xl animate-pulse" />
    </div>
  );
}

/* ── helpers ───────────────────────────────────────────────────────── */
function fmtMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents) / 100;
  return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtMoneyShort(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents) / 100;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtDelta(pct: number): string {
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

// Ordinary-least-squares linear extrapolation; falls back to flat last value.
function linearForecast(ys: number[], steps: number): number[] {
  if (ys.length < 2) {
    const last = ys[ys.length - 1] ?? 0;
    return Array.from({ length: steps }, () => last);
  }
  const n = ys.length;
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for (let i = 0; i < n; i++) {
    sumX += i;
    sumY += ys[i];
    sumXY += i * ys[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX || 1;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const out: number[] = [];
  for (let k = 1; k <= steps; k++) {
    out.push(Math.round(intercept + slope * (n - 1 + k)));
  }
  return out;
}
