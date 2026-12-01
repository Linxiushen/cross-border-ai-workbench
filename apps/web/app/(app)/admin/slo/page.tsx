'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { createPollLoop } from '@/lib/poll-loop';
import { toast } from '@/components/ui/toast';
import { TableCardStack } from '@/components/ui/table-card-stack';

type RouteRow = {
  method: string;
  route: string;
  totalLastHour: number;
  totalLast24h: number;
  errorsLastHour: number;
  errorsLast24h: number;
  errorRateHour: number;
  errorRate24h: number;
  p50: number;
  p95: number;
  p99: number;
  rps: number;
  slowest: number;
};

type Overview = {
  source: 'prom' | 'trace' | 'mock';
  generatedAt: string;
  uptimeSeconds: number;
  totalRequestsHour: number;
  totalRequests24h: number;
  errorRateHour: number;
  errorRate24h: number;
  rps: number;
  p50Global: number;
  p95Global: number;
  p99Global: number;
  routes: RouteRow[];
  slowestRoutes: RouteRow[];
};

async function fetchOverview(signal: AbortSignal): Promise<Overview> {
  return request<Overview>('/admin/slo', { cache: 'no-store', signal });
}

export default function SloPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [filter, setFilter] = useState<'all' | 'errors' | 'slow'>('all');
  const loadRequests = useRef(createLatestRequestGuard());

  const load = useCallback(async () => {
    const ticket = loadRequests.current.begin();
    setLoading(true);
    try {
      const overview = await fetchOverview(ticket.signal);
      if (loadRequests.current.isCurrent(ticket)) setData(overview);
    } catch (error) {
      if (loadRequests.current.isCurrent(ticket) && !isAbortError(error)) {
        toast.error('SLO 数据加载失败');
      }
    } finally {
      if (loadRequests.current.isCurrent(ticket)) setLoading(false);
      loadRequests.current.finish(ticket);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => loadRequests.current.cancel();
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const loop = createPollLoop(load, 15_000);
    loop.start();
    return () => loop.stop();
  }, [autoRefresh, load]);

  const routes = useMemo(() => {
    if (!data) return [];
    if (filter === 'errors') return data.routes.filter((r) => r.errorRate24h > 0);
    if (filter === 'slow') return [...data.routes].sort((a, b) => b.p95 - a.p95).slice(0, 25);
    return data.routes;
  }, [data, filter]);

  const uptime = formatUptime(data?.uptimeSeconds ?? 0);
  const errorPctHour = data ? (data.errorRateHour * 100).toFixed(2) : '—';
  const errorPct24 = data ? (data.errorRate24h * 100).toFixed(2) : '—';
  const sourceBadge = badgeForSource(data?.source);

  const routeColumns = useMemo(
    () => [
      {
        key: 'method',
        label: 'method',
        mobileVisible: false,
        render: (r: RouteRow) => (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-cream-200 text-ink-700">
            {r.method}
          </span>
        ),
      },
      {
        key: 'route',
        label: 'route',
        mobileEmphasis: 'title' as const,
        render: (r: RouteRow) => (
          <span className="font-mono text-[11px] text-ink-700 max-w-[26rem] truncate inline-block">
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-cream-200 text-ink-700 mr-2 md:hidden">
              {r.method}
            </span>
            {r.route}
          </span>
        ),
      },
      {
        key: 'totalLastHour',
        label: '1h 请求',
        mobileVisible: false,
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <span className="tabular-nums">{r.totalLastHour}</span>,
      },
      {
        key: 'totalLast24h',
        label: '24h 请求',
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <span className="tabular-nums">{r.totalLast24h}</span>,
      },
      {
        key: 'errorRate24h',
        label: '错误率 24h',
        mobileEmphasis: 'subtitle' as const,
        className: 'text-right',
        render: (r: RouteRow) => <ErrorBadge rate={r.errorRate24h} count={r.errorsLast24h} />,
      },
      {
        key: 'p50',
        label: 'p50',
        mobileVisible: false,
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <span className="tabular-nums">{r.p50}ms</span>,
      },
      {
        key: 'p95',
        label: 'p95',
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <LatencyCell ms={r.p95} threshold={500} />,
      },
      {
        key: 'p99',
        label: 'p99',
        mobileVisible: false,
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <LatencyCell ms={r.p99} threshold={1500} />,
      },
      {
        key: 'rps',
        label: 'RPS',
        className: 'text-right tabular-nums text-ink-500',
        render: (r: RouteRow) => (
          <span className="tabular-nums text-ink-500">{r.rps.toFixed(3)}</span>
        ),
      },
    ],
    [],
  );

  const slowestColumns = useMemo(
    () => [
      {
        key: 'idx',
        label: '#',
        mobileVisible: false,
        render: (r: RouteRow & { _i?: number }) => (
          <span className="text-ink-400 tabular-nums">{r._i ?? ''}</span>
        ),
      },
      {
        key: 'route',
        label: 'route',
        mobileEmphasis: 'title' as const,
        render: (r: RouteRow) => (
          <span className="font-mono text-[11px] text-ink-700">
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-cream-200 text-ink-700 mr-2">
              {r.method}
            </span>
            {r.route}
          </span>
        ),
      },
      {
        key: 'p50',
        label: 'p50',
        mobileVisible: false,
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <span className="tabular-nums">{r.p50}ms</span>,
      },
      {
        key: 'p95',
        label: 'p95',
        mobileEmphasis: 'subtitle' as const,
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <LatencyCell ms={r.p95} threshold={500} />,
      },
      {
        key: 'p99',
        label: 'p99',
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <LatencyCell ms={r.p99} threshold={1500} />,
      },
      {
        key: 'slowest',
        label: '最慢一次',
        mobileVisible: false,
        className: 'text-right tabular-nums text-ink-500',
        render: (r: RouteRow) => (
          <span className="tabular-nums text-ink-500">{r.slowest}ms</span>
        ),
      },
      {
        key: 'totalLast24h',
        label: '24h 请求',
        className: 'text-right tabular-nums',
        render: (r: RouteRow) => <span className="tabular-nums">{r.totalLast24h}</span>,
      },
    ],
    [],
  );

  const slowestRows = useMemo(
    () => (data?.slowestRoutes ?? []).map((r, i) => ({ ...r, _i: i + 1 })),
    [data],
  );

  return (
    <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-7xl mx-auto">
      <div className="mb-8">
        <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
          ADMIN · SLO / HEALTH
        </div>
        <div className="flex flex-col md:flex-row md:items-baseline gap-2 md:gap-3 flex-wrap">
          <h1 className="font-sans text-2xl sm:text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
            健康与 SLO 看板
          </h1>
          {data && (
            <span
              className={`self-start md:self-auto px-2 py-0.5 text-[10px] uppercase tracking-eyebrow rounded-full font-medium ${sourceBadge.cls}`}
            >
              {sourceBadge.label}
            </span>
          )}
        </div>
        <p className="text-sm text-ink-500 mt-2">
          按路由统计的错误率、延迟分位与吞吐量。每 15 秒自动刷新一次。
          {data && (
            <span className="ml-2 text-ink-400">
              · 生成于 {new Date(data.generatedAt).toLocaleTimeString()}
            </span>
          )}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {(['all', 'errors', 'slow'] as const).map((k) => (
            <button
              key={k}
              onClick={() => setFilter(k)}
              className={`px-3 py-1.5 text-xs rounded-full border font-medium transition-all ${
                filter === k
                  ? 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400 hover:bg-cream-50'
              }`}
            >
              {k === 'all' ? '全部路由' : k === 'errors' ? '仅有错误' : '按慢度倒序'}
            </button>
          ))}
          <button
            onClick={() => setAutoRefresh((v) => !v)}
            className={`md:ml-2 px-3 py-1.5 text-xs rounded-full border font-medium transition-all ${
              autoRefresh
                ? 'bg-claude-orange/10 border-claude-orange/40 text-claude-orange'
                : 'bg-white text-ink-500 border-cream-400 hover:bg-cream-50'
            }`}
          >
            {autoRefresh ? '● 自动刷新' : '○ 已暂停'}
          </button>
          <button
            onClick={load}
            className="px-3 py-1.5 text-sm rounded-full border font-medium bg-white text-ink-500 border-cream-400 hover:bg-cream-50"
          >
            ↻ 立即刷新
          </button>
        </div>
      </div>

      <section
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-8"
        aria-label="KPI"
      >
        <Kpi label="运行时长" value={uptime} hint="自上次重启" />
        <Kpi
          label="错误率 · 1h"
          value={`${errorPctHour}%`}
          hint={`${data?.totalRequestsHour ?? 0} 请求`}
          tone={(data?.errorRateHour ?? 0) > 0.01 ? 'red' : 'green'}
        />
        <Kpi
          label="错误率 · 24h"
          value={`${errorPct24}%`}
          hint={`${data?.totalRequests24h ?? 0} 请求`}
          tone={(data?.errorRate24h ?? 0) > 0.01 ? 'red' : 'green'}
        />
        <Kpi label="RPS" value={data ? data.rps.toFixed(2) : '—'} hint="last hour" />
        <Kpi label="p95 全站" value={data ? `${data.p95Global}ms` : '—'} hint="weighted" />
        <Kpi label="p99 全站" value={data ? `${data.p99Global}ms` : '—'} hint="weighted" />
      </section>

      <section className="mb-8">
        <div className="px-1 mb-3 flex items-baseline justify-between">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">按路由</h2>
          <span className="text-[11px] text-ink-400">{routes.length} routes</span>
        </div>
        <TableCardStack<RouteRow>
          columns={routeColumns}
          rows={routes}
          rowKey={(r) => `${r.method}-${r.route}`}
          emptyState={
            <div className="rounded-2xl border border-cream-400 bg-white px-3 py-8 text-center text-ink-400 text-sm">
              {loading && !data ? '加载中…' : '暂无数据'}
            </div>
          }
        />
      </section>

      <section className="mb-8">
        <div className="px-1 mb-3 flex items-baseline justify-between">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">Top 10 慢路由</h2>
          <span className="text-[11px] text-ink-400">按 p95 倒序</span>
        </div>
        <TableCardStack<RouteRow & { _i?: number }>
          columns={slowestColumns}
          rows={slowestRows}
          rowKey={(r) => `slow-${r.method}-${r.route}`}
          emptyState={
            <div className="rounded-2xl border border-cream-400 bg-white px-3 py-8 text-center text-ink-400 text-sm">
              {loading ? '加载中…' : '暂无数据'}
            </div>
          }
        />
      </section>
    </main>
  );
}

function Kpi({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  hint: string;
  tone?: 'neutral' | 'red' | 'green';
}) {
  const toneCls =
    tone === 'red'
      ? 'text-red-600'
      : tone === 'green'
      ? 'text-emerald-700'
      : 'text-ink-900';
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-4">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</div>
      <div className={`mt-1 font-serif text-2xl tabular-nums tracking-tightish ${toneCls}`}>{value}</div>
      <div className="mt-1 text-[11px] text-ink-500 truncate">{hint}</div>
    </div>
  );
}

function ErrorBadge({ rate, count }: { rate: number; count: number }) {
  const pct = (rate * 100).toFixed(2);
  if (rate === 0) {
    return <span className="text-emerald-700 text-[11px]">0%</span>;
  }
  const cls =
    rate >= 0.05
      ? 'bg-red-50 text-red-700'
      : rate >= 0.01
      ? 'bg-amber-50 text-amber-800'
      : 'bg-cream-200 text-ink-700';
  return (
    <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${cls}`}>
      {pct}% · {count}
    </span>
  );
}

function LatencyCell({ ms, threshold }: { ms: number; threshold: number }) {
  if (ms === 0) return <span className="text-ink-400">—</span>;
  const cls = ms > threshold * 2 ? 'text-red-600' : ms > threshold ? 'text-amber-700' : 'text-ink-700';
  return <span className={cls}>{ms}ms</span>;
}

function formatUptime(s: number): string {
  if (s <= 0) return '—';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function badgeForSource(src?: string) {
  if (src === 'prom') return { label: 'PROM', cls: 'bg-emerald-50 text-emerald-700' };
  if (src === 'trace') return { label: 'TRACE', cls: 'bg-amber-50 text-amber-800' };
  if (src === 'mock') return { label: 'MOCK', cls: 'bg-cream-200 text-ink-600' };
  return { label: '…', cls: 'bg-cream-200 text-ink-500' };
}
