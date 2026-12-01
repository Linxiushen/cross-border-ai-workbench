'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { request } from '@/lib/api';
import { createLatestRequestGuard } from '@/lib/latest-request';
import { toast } from '@/components/ui/toast';

const CostSeriesChart = dynamic(
  () => import('@/components/admin/cost-charts').then((m) => m.CostSeriesChart),
  { ssr: false, loading: () => <ChartFallback /> },
);
const CostByModelChart = dynamic(
  () => import('@/components/admin/cost-charts').then((m) => m.CostByModelChart),
  { ssr: false, loading: () => <ChartFallback /> },
);
const CostByToolChart = dynamic(
  () => import('@/components/admin/cost-charts').then((m) => m.CostByToolChart),
  { ssr: false, loading: () => <ChartFallback /> },
);

function ChartFallback() {
  return (
    <div className="h-full w-full flex items-center justify-center text-sm text-ink-400 animate-pulse">
      加载图表…
    </div>
  );
}

type Range = 1 | 7 | 30;

type Latency = {
  sampleSize: number;
  durationMs: { p50: number; p95: number; p99: number };
  avgCostUsd: number;
  avgTokensIn: number;
  avgTokensOut: number;
};

type Span = {
  id: string;
  toolName: string;
  durationMs: number | null;
  costUsd: number | null;
  status: string;
  startedAt: string;
  runTraceId: string;
};

export default function ObservabilityPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [range, setRange] = useState<Range>(7);
  const [series, setSeries] = useState<any[] | null>(null);
  const [byModel, setByModel] = useState<any[] | null>(null);
  const [byTool, setByTool] = useState<any[] | null>(null);
  const [latency, setLatency] = useState<Latency | null>(null);
  const [topSpans, setTopSpans] = useState<Span[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [spanQuery, setSpanQuery] = useState('');
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const loadRequests = useRef(createLatestRequestGuard());

  // hydrate range from URL
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const r = url.searchParams.get('range');
    if (r === '1' || r === '7' || r === '30') setRange(Number(r) as Range);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.searchParams.set('range', String(range));
    window.history.replaceState(null, '', url.toString());
  }, [range]);

  const load = useCallback(async () => {
    const ticket = loadRequests.current.begin();
    setLoading(true);
    try {
      const [seriesResult, modelResult, toolResult, latencyResult, spansResult] = await Promise.allSettled([
        request<any[]>(`/agent/traces/cost-series?days=${range}`, { signal: ticket.signal }),
        request<any[]>(`/agent/traces/cost-by-model?days=${range}`, { signal: ticket.signal }),
        request<any[]>(`/agent/traces/cost-by-tool?days=${range}`, { signal: ticket.signal }),
        request<Latency>(`/agent/traces/latency-percentiles?days=${range}`, { signal: ticket.signal }),
        request<Span[]>(`/agent/traces/top-spans?days=${range}`, { signal: ticket.signal }),
      ]);
      if (!loadRequests.current.isCurrent(ticket)) return;

      let successCount = 0;
      if (seriesResult.status === 'fulfilled') { setSeries(seriesResult.value); successCount += 1; }
      if (modelResult.status === 'fulfilled') { setByModel(modelResult.value); successCount += 1; }
      if (toolResult.status === 'fulfilled') { setByTool(toolResult.value); successCount += 1; }
      if (latencyResult.status === 'fulfilled') { setLatency(latencyResult.value); successCount += 1; }
      if (spansResult.status === 'fulfilled') { setTopSpans(spansResult.value); successCount += 1; }
      if (successCount > 0) setLastLoadedAt(new Date());
      if (successCount === 0) toast.error('观测数据加载失败');
    } finally {
      if (loadRequests.current.isCurrent(ticket)) setLoading(false);
      loadRequests.current.finish(ticket);
    }
  }, [range]);

  // model breakdown totals — show top 3 share inline
  const modelBreakdown = useMemo(() => {
    if (!byModel || byModel.length === 0) return { total: 0, top: [] as { name: string; cost: number; pct: number }[] };
    const items = byModel.map((m: any) => ({
      name: String(m.model ?? m.name ?? '—'),
      cost: Number(m.costUsd ?? m.cost ?? 0),
    }));
    const total = items.reduce((s, x) => s + x.cost, 0) || 1;
    items.sort((a, b) => b.cost - a.cost);
    const top = items.slice(0, 3).map((x) => ({ ...x, pct: (x.cost / total) * 100 }));
    return { total, top };
  }, [byModel]);

  const filteredTopSpans = useMemo(() => {
    if (!topSpans) return [];
    const q = spanQuery.trim().toLowerCase();
    if (!q) return topSpans;
    return topSpans.filter(
      (s) =>
        s.toolName.toLowerCase().includes(q) ||
        s.status.toLowerCase().includes(q) ||
        s.runTraceId.toLowerCase().includes(q),
    );
  }, [topSpans, spanQuery]);

  // keyboard: r refresh
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.key === 'r') {
        load();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [load]);

  useEffect(() => {
    void load();
    return () => loadRequests.current.cancel();
  }, [load]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      <div className="mb-8">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          ADMIN · OBSERVABILITY
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">Agent 可观测面板</h1>
        <p className="text-sm text-ink-500 mt-2">
          基于 AgentRunTrace + ToolCallSpan 的实时聚合 · 仅管理员可见
        </p>

        <div className="mt-5 flex items-center gap-2" role="tablist" aria-label="时间范围">
          {([1, 7, 30] as Range[]).map((d) => (
            <button
              key={d}
              role="tab"
              aria-selected={range === d}
              onClick={() => setRange(d)}
              className={`px-3 py-1.5 text-xs rounded-full border font-medium transition-all ${
                range === d
                  ? 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400 hover:bg-cream-50'
              }`}
            >
              最近 {d === 1 ? '24 小时' : `${d} 天`}
            </button>
          ))}
          <button
            onClick={load}
            className="ml-2 px-3 py-1.5 text-xs rounded-full border font-medium bg-white text-ink-500 border-cream-400 hover:bg-cream-50"
            title="按 r 刷新"
          >
            ↻ 刷新
          </button>
          {lastLoadedAt && (
            <span className="text-[10px] text-ink-400 ml-1 hidden sm:inline">
              · 数据于 {lastLoadedAt.toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>

      {/* error rate ribbon (uses top-span error share as proxy for incident signal) */}
      {topSpans && topSpans.length > 0 && (() => {
        const errs = topSpans.filter((s) => s.status === 'error');
        if (errs.length === 0) return null;
        errs.sort(
          (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
        );
        const last = errs[0];
        const rate = errs.length / topSpans.length;
        return (
          <div className="mb-5 flex items-center justify-between gap-4 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-800">
            <div className="flex items-center gap-3 min-w-0">
              <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse" />
              <span className="font-medium">观测到失败 span</span>
              <span className="font-mono truncate">
                {last.toolName} · {new Date(last.startedAt).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-3 flex-shrink-0">
              <span className="tabular-nums">
                Top {topSpans.length} 中失败 {(rate * 100).toFixed(0)}%
              </span>
              <button
                onClick={() => setSpanQuery('error')}
                className="text-red-700 underline hover:text-red-900 font-medium"
              >
                筛选失败
              </button>
            </div>
          </div>
        );
      })()}

      <section
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8"
        aria-label="关键指标"
      >
        <StatCard
          label="P50 时长"
          value={latency ? `${latency.durationMs.p50}ms` : '—'}
          hint={loading ? '加载中…' : `样本 ${latency?.sampleSize ?? 0} runs`}
        />
        <StatCard
          label="P95 时长"
          value={latency ? `${latency.durationMs.p95}ms` : '—'}
          hint="95% 在此以下"
        />
        <StatCard
          label="P99 时长"
          value={latency ? `${latency.durationMs.p99}ms` : '—'}
          hint="尾延迟"
        />
        <StatCard
          label="平均 cost / run"
          value={latency ? `$${latency.avgCostUsd.toFixed(4)}` : '—'}
          hint={
            latency ? `${latency.avgTokensIn}↘ / ${latency.avgTokensOut}↗ tokens` : ''
          }
        />
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
        <ChartCard
          title="Cost / run 趋势"
          hint={`最近 ${range} 天 · 按日聚合`}
        >
          {series && series.length > 0 ? (
            <div className="h-72">
              <CostSeriesChart data={series} />
            </div>
          ) : (
            <Empty msg={loading ? '加载中…' : '暂无数据'} />
          )}
        </ChartCard>

        <ChartCard title="按 model 分布" hint="cost USD 降序">
          {byModel && byModel.length > 0 ? (
            <div className="space-y-3">
              <div className="h-56">
                <CostByModelChart data={byModel} />
              </div>
              {modelBreakdown.top.length > 0 && (
                <div className="border-t border-cream-200 pt-3 space-y-1.5">
                  {modelBreakdown.top.map((m) => (
                    <div key={m.name} className="flex items-center gap-3 text-[11px]">
                      <span className="font-mono text-ink-700 truncate flex-1">{m.name}</span>
                      <div className="w-32 h-1.5 rounded-full bg-cream-200 overflow-hidden">
                        <div
                          className="h-full bg-claude-orange/70"
                          style={{ width: `${Math.min(100, m.pct)}%` }}
                        />
                      </div>
                      <span className="tabular-nums text-ink-500 w-12 text-right">
                        ${m.cost.toFixed(4)}
                      </span>
                      <span className="tabular-nums text-ink-400 w-10 text-right">
                        {m.pct.toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <Empty msg={loading ? '加载中…' : '暂无 model 调用 — 等 agent 跑过几轮再来'} />
          )}
        </ChartCard>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
        <ChartCard title="工具调用频次 Top 12" hint="次数倒序">
          {byTool && byTool.length > 0 ? (
            <div className="h-80">
              <CostByToolChart data={byTool} />
            </div>
          ) : (
            <Empty msg={loading ? '加载中…' : '暂无 tool span'} />
          )}
        </ChartCard>

        <ChartCard title="Top 20 最贵 span" hint="cost USD 降序">
          {topSpans && topSpans.length > 0 ? (
            <div className="space-y-2">
              <div className="relative">
                <input
                  value={spanQuery}
                  onChange={(e) => setSpanQuery(e.target.value)}
                  placeholder="搜索 tool / status / runTraceId…"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-cream-400 bg-white text-ink-800 placeholder-ink-400 focus:outline-none focus:border-claude-orange/60"
                />
                {spanQuery && (
                  <button
                    onClick={() => setSpanQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700"
                    aria-label="Clear"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="overflow-x-auto max-h-72 -mx-2">
                <table className="min-w-full text-xs">
                  <thead className="bg-cream-100 text-ink-500 sticky top-0">
                    <tr>
                      <th scope="col" className="text-left px-2 py-1.5 font-medium">tool</th>
                      <th scope="col" className="text-right px-2 py-1.5 font-medium">cost</th>
                      <th scope="col" className="text-right px-2 py-1.5 font-medium">ms</th>
                      <th scope="col" className="text-left px-2 py-1.5 font-medium">status</th>
                      <th scope="col" className="text-left px-2 py-1.5 font-medium w-8"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTopSpans.map((s) => (
                      <tr key={s.id} className="border-t border-cream-200 hover:bg-cream-50">
                        <td className="px-2 py-1.5 font-mono text-[11px]">{s.toolName}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">
                          ${(s.costUsd ?? 0).toFixed(4)}
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-ink-500">
                          {s.durationMs ?? '—'}
                        </td>
                        <td className="px-2 py-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              s.status === 'success' || s.status === 'ok'
                                ? 'bg-emerald-50 text-emerald-700'
                                : s.status === 'error'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-cream-200 text-ink-600'
                            }`}
                          >
                            {s.status}
                          </span>
                        </td>
                        <td className="px-2 py-1.5">
                          <a
                            href={`/traces?r=${encodeURIComponent(s.runTraceId)}&s=${encodeURIComponent(s.id)}`}
                            className="text-claude-orange hover:underline text-[10px] font-medium"
                            title="在 trace 视图打开"
                          >
                            ↗
                          </a>
                        </td>
                      </tr>
                    ))}
                    {filteredTopSpans.length === 0 && spanQuery && (
                      <tr>
                        <td colSpan={5} className="text-center py-6 text-ink-400 text-[11px]">
                          无匹配 — 试试清空搜索
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <Empty msg={loading ? '加载中…' : '暂无 span — 让 agent 跑几次就有了'} />
          )}
        </ChartCard>
      </section>
    </main>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-4">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</div>
      <div className="mt-1 font-serif text-2xl text-ink-900 tracking-tightish tabular-nums">{value}</div>
      <div className="mt-1 text-[11px] text-ink-500 truncate">{hint}</div>
    </div>
  );
}

function ChartCard({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5">
      <div className="flex items-baseline justify-between mb-4">
        <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{title}</h2>
        {hint && <span className="text-[11px] text-ink-400">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Empty({ msg }: { msg: string }) {
  return (
    <div className="h-56 flex items-center justify-center text-sm text-ink-400">{msg}</div>
  );
}
