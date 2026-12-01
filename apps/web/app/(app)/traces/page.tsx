'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import {
  SpanTree,
  SpanDetailDrawer,
  type SpanLike,
} from '@/components/traces/span-tree';

const CostChart = dynamic(
  () => import('@/components/traces/cost-chart').then((m) => m.CostChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full flex items-center justify-center text-sm text-ink-400 animate-pulse">
        加载图表中…
      </div>
    ),
  },
);

/* ──────────────── types ──────────────── */

type ConversationRow = {
  conversationId: string;
  runCount: number;
  lastRunAt: string | null;
};

type RunTrace = {
  id: string;
  tenantId: string;
  conversationId: string;
  messageId: string | null;
  model: string | null;
  totalTokensIn: number | null;
  totalTokensOut: number | null;
  totalCostUsd: number | null;
  durationMs: number | null;
  status: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt: string | null;
  errorReason: string | null;
};

type RunDetail = { run: RunTrace; spans: SpanLike[] };

type CostBucket = { day: string; costUsd: number; tokensIn: number; tokensOut: number; runs: number };

type StatusFilter = 'all' | 'done' | 'running' | 'failed';

/* ──────────────── fetch helper ──────────────── */

async function jget<T>(path: string): Promise<T | null> {
  const token = getToken();
  if (!token) return null;
  const r = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  return r.json();
}

/* ──────────────── page wrapper ──────────────── */

export default function TracesPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunTrace[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [series, setSeries] = useState<CostBucket[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  const runListRef = useRef<HTMLDivElement | null>(null);

  /* ── deep-link hydration (?c=&r=&s=) ── */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const c = url.searchParams.get('c');
    const r = url.searchParams.get('r');
    const s = url.searchParams.get('s');
    if (c) setActiveConvId(c);
    if (r) setActiveRunId(r);
    if (s) setSelectedSpanId(s);
  }, []);

  // sync state -> URL (debounced via rAF)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const id = requestAnimationFrame(() => {
      const url = new URL(window.location.href);
      const set = (k: string, v: string | null) =>
        v ? url.searchParams.set(k, v) : url.searchParams.delete(k);
      set('c', activeConvId);
      set('r', activeRunId);
      set('s', selectedSpanId);
      window.history.replaceState(null, '', url.toString());
    });
    return () => cancelAnimationFrame(id);
  }, [activeConvId, activeRunId, selectedSpanId]);

  // initial load
  useEffect(() => {
    (async () => {
      setLoading(true);
      const [convs, cost] = await Promise.all([
        jget<ConversationRow[]>('/api/v1/agent/traces/conversations'),
        jget<CostBucket[]>('/api/v1/agent/traces/cost-series?days=7'),
      ]);
      setConversations(convs ?? []);
      setSeries(cost ?? []);
      if (convs && convs.length > 0 && !activeConvId) setActiveConvId(convs[0].conversationId);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // runs for conv
  useEffect(() => {
    if (!activeConvId) {
      setRuns([]);
      return;
    }
    (async () => {
      const list = await jget<RunTrace[]>(
        `/api/v1/agent/traces?conversationId=${encodeURIComponent(activeConvId)}&limit=100`,
      );
      setRuns(list ?? []);
      if (!activeRunId && list && list.length > 0) setActiveRunId(list[0].id);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConvId]);

  // detail
  useEffect(() => {
    if (!activeRunId) {
      setDetail(null);
      return;
    }
    (async () => {
      const d = await jget<RunDetail>(`/api/v1/agent/traces/${activeRunId}`);
      setDetail(d);
    })();
  }, [activeRunId]);

  // totals
  const totals = useMemo(() => {
    let costUsd = 0;
    let tokens = 0;
    let runsCount = 0;
    for (const b of series) {
      costUsd += b.costUsd;
      tokens += b.tokensIn + b.tokensOut;
      runsCount += b.runs;
    }
    return { costUsd, tokens, runs: runsCount };
  }, [series]);

  // error ribbon: latest failed run from currently loaded conv list
  const lastIncident = useMemo(() => {
    const failed = runs.filter((r) => r.status === 'failed');
    if (failed.length === 0) return null;
    failed.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
    return failed[0];
  }, [runs]);

  const errorRate7d = useMemo(() => {
    const failedShare =
      runs.length === 0 ? 0 : runs.filter((r) => r.status === 'failed').length / runs.length;
    return failedShare;
  }, [runs]);

  // filtered runs
  const filteredRuns = useMemo(() => {
    const q = query.trim().toLowerCase();
    return runs.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      const hay =
        `${r.id} ${r.conversationId} ${r.model ?? ''} ${r.errorReason ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [runs, query, statusFilter]);

  // ensure active run is in filtered list
  useEffect(() => {
    if (filteredRuns.length === 0) return;
    if (!activeRunId || !filteredRuns.find((r) => r.id === activeRunId)) {
      setActiveRunId(filteredRuns[0].id);
    }
  }, [filteredRuns, activeRunId]);

  // span lookups
  const spans = detail?.spans ?? [];
  const maxSpanMs = useMemo(
    () => spans.reduce((m, s) => Math.max(m, s.durationMs ?? 0), 0),
    [spans],
  );
  const selectedSpan = useMemo(
    () => spans.find((s) => s.id === selectedSpanId) ?? null,
    [spans, selectedSpanId],
  );

  // keyboard nav: j/k between runs, Esc closes drawer, / focuses search
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inField = tag === 'input' || tag === 'textarea';
      if (e.key === 'Escape' && selectedSpanId) {
        setSelectedSpanId(null);
        e.preventDefault();
        return;
      }
      if (inField) return;
      if (e.key === '/') {
        searchRef.current?.focus();
        e.preventDefault();
        return;
      }
      if ((e.key === 'j' || e.key === 'k') && filteredRuns.length > 0) {
        const idx = Math.max(0, filteredRuns.findIndex((r) => r.id === activeRunId));
        const next =
          e.key === 'j'
            ? Math.min(filteredRuns.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        setActiveRunId(filteredRuns[next].id);
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filteredRuns, activeRunId, selectedSpanId]);

  const copyShareLink = useCallback(() => {
    try {
      void navigator.clipboard.writeText(window.location.href);
      toast.success('已复制分享链接');
    } catch {
      toast.error('复制失败');
    }
  }, []);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      {/* header */}
      <div className="mb-6">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Observability
        </div>
        <div className="flex items-baseline justify-between gap-4 flex-wrap">
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">Agent 可观测性</h1>
          <div className="flex items-center gap-2">
            <button
              onClick={copyShareLink}
              className="px-3 py-1.5 text-xs rounded-full border font-medium bg-white text-ink-600 border-cream-400 hover:bg-cream-50"
              title="复制当前 URL 以分享当前 trace 视图"
            >
              ↗ 分享视图
            </button>
            <span className="text-[10px] text-ink-400 hidden md:inline">
              快捷键 <kbd className="font-mono px-1 border border-cream-300 rounded">/</kbd> 搜索 ·{' '}
              <kbd className="font-mono px-1 border border-cream-300 rounded">j</kbd>/
              <kbd className="font-mono px-1 border border-cream-300 rounded">k</kbd> 切换 ·{' '}
              <kbd className="font-mono px-1 border border-cream-300 rounded">Esc</kbd> 关闭
            </span>
          </div>
        </div>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          每一次 agent run、每一次 tool 调用、每一次失败 —— 全链路可追溯,7 天成本趋势一眼可见
        </p>
      </div>

      {/* error ribbon */}
      {lastIncident && (
        <div className="mb-5 flex items-center justify-between gap-4 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-800">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-block h-2 w-2 rounded-full bg-red-500 animate-pulse" />
            <span className="font-medium">最近一次故障</span>
            <span className="font-mono truncate">
              run {lastIncident.id.slice(0, 8)}… · {new Date(lastIncident.startedAt).toLocaleString()}
            </span>
            <span className="text-red-700/80 truncate hidden md:inline">
              {lastIncident.errorReason ?? '未知原因'}
            </span>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            <span className="tabular-nums">
              失败率 {(errorRate7d * 100).toFixed(1)}%
            </span>
            <button
              onClick={() => {
                setActiveRunId(lastIncident.id);
                setStatusFilter('failed');
              }}
              className="text-red-700 underline hover:text-red-900 font-medium"
            >
              定位
            </button>
          </div>
        </div>
      )}

      {/* totals + cost trend */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-6">
        <StatCard label="近 7 天总成本" value={`$${totals.costUsd.toFixed(4)}`} hint="USD · 仅含已记录" />
        <StatCard label="近 7 天 Tokens" value={totals.tokens.toLocaleString()} hint="In + Out" />
        <StatCard label="近 7 天 Runs" value={totals.runs.toLocaleString()} hint="Agent runs 完整执行" />
      </section>

      <section className="bg-white border border-cream-400 rounded-2xl p-5 mb-8">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">7 天成本趋势</h2>
          <span className="text-[11px] text-ink-400">USD · 按 startedAt 当日聚合</span>
        </div>
        {series.length === 0 ? (
          <EmptyHint
            title="暂无成本数据"
            hint="agent 运行后,聚合结果将在这里以日为单位呈现"
          />
        ) : (
          <div className="h-56">
            <CostChart series={series} />
          </div>
        )}
      </section>

      {/* filter rail */}
      <div className="mb-4 flex flex-col sm:flex-row gap-3 sm:items-center">
        <div className="relative flex-1">
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 run id / model / 错误消息… (按 /)"
            aria-label="搜索运行 ID、模型或错误消息"
            className="w-full px-3 py-2 text-sm rounded-xl border border-cream-400 bg-white text-ink-800 placeholder-ink-400 focus:outline-none focus:border-claude-orange/60"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 text-sm"
              aria-label="Clear search"
            >
              ×
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5" role="tablist" aria-label="状态过滤">
          {(['all', 'done', 'running', 'failed'] as StatusFilter[]).map((s) => (
            <button
              key={s}
              role="tab"
              aria-selected={statusFilter === s}
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 text-xs rounded-full border font-medium transition-colors ${
                statusFilter === s
                  ? s === 'failed'
                    ? 'bg-red-600 text-white border-red-600'
                    : s === 'running'
                    ? 'bg-amber-500 text-white border-amber-500'
                    : s === 'done'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-ink-900 text-cream-50 border-ink-900'
                  : 'bg-white text-ink-600 border-cream-400 hover:bg-cream-50'
              }`}
            >
              {s === 'all' ? '全部' : s === 'done' ? '成功' : s === 'running' ? '进行中' : '失败'}
            </button>
          ))}
        </div>
      </div>

      {/* 3-pane drill-down */}
      <section className="grid grid-cols-1 lg:grid-cols-[260px,300px,1fr] gap-5">
        {/* conversations */}
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-cream-200 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium flex items-center justify-between">
            <span>对话</span>
            <span className="text-ink-400 normal-case tracking-normal">{conversations.length}</span>
          </div>
          <div className="max-h-[520px] overflow-y-auto">
            {loading && <div className="px-4 py-6 text-xs text-ink-400">加载中…</div>}
            {!loading && conversations.length === 0 && (
              <EmptyHint
                small
                title="暂无 trace"
                hint="跑一次 agent,这里就会出现对话条目"
              />
            )}
            {conversations.map((c) => {
              const active = c.conversationId === activeConvId;
              return (
                <button
                  key={c.conversationId}
                  onClick={() => {
                    setActiveConvId(c.conversationId);
                    setActiveRunId(null);
                    setSelectedSpanId(null);
                  }}
                  className={`w-full text-left px-4 py-3 border-b border-cream-100 transition-colors ${
                    active ? 'bg-claude-50' : 'hover:bg-cream-50'
                  }`}
                >
                  <div className="text-xs font-mono text-ink-700 truncate">
                    {c.conversationId.slice(0, 8)}…
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-ink-500">
                    <span>{c.runCount} runs</span>
                    <span>{c.lastRunAt ? new Date(c.lastRunAt).toLocaleString() : '—'}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* runs */}
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden" ref={runListRef}>
          <div className="px-4 py-3 border-b border-cream-200 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium flex items-center justify-between">
            <span>Runs</span>
            <span className="text-ink-400 normal-case tracking-normal">
              {filteredRuns.length}/{runs.length}
            </span>
          </div>
          <div className="max-h-[520px] overflow-y-auto">
            {filteredRuns.length === 0 && (
              <EmptyHint
                small
                title={runs.length === 0 ? '选个对话查看 runs' : '无匹配 run'}
                hint={runs.length === 0 ? '左侧点击一个对话即可' : '尝试清空搜索或换个状态'}
              />
            )}
            {filteredRuns.map((r) => {
              const active = r.id === activeRunId;
              return (
                <button
                  key={r.id}
                  onClick={() => {
                    setActiveRunId(r.id);
                    setSelectedSpanId(null);
                  }}
                  className={`w-full text-left px-4 py-3 border-b border-cream-100 transition-colors ${
                    active ? 'bg-claude-50' : 'hover:bg-cream-50'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono text-ink-700 truncate">{r.id.slice(0, 8)}…</span>
                    <StatusBadge status={r.status} />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-ink-500">
                    <span className="truncate">{r.model ?? '—'}</span>
                    <span className="tabular-nums">{r.durationMs != null ? `${r.durationMs}ms` : '…'}</span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between text-[10px] text-ink-400">
                    <span>{new Date(r.startedAt).toLocaleString()}</span>
                    <span className="tabular-nums">
                      {r.totalCostUsd != null ? `$${r.totalCostUsd.toFixed(4)}` : '—'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* span tree */}
        <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-cream-200 flex items-center justify-between gap-2">
            <span className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
              Spans
            </span>
            {detail?.run && (
              <div className="flex items-center gap-3 text-[10px] text-ink-400">
                <span className="font-mono">{detail.run.id.slice(0, 12)}…</span>
                <span>·</span>
                <span className="tabular-nums">{detail.spans.length} spans</span>
                {detail.run.durationMs != null && (
                  <>
                    <span>·</span>
                    <span className="tabular-nums">{detail.run.durationMs}ms</span>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="max-h-[520px] overflow-y-auto p-3">
            {!detail && (
              <EmptyHint
                title="选个 run 查看 span 树"
                hint="左侧 Runs 列点击任意一条,即可看到完整 tool 调用链"
              />
            )}
            {detail && detail.spans.length === 0 && (
              <EmptyHint
                title="此 run 没有 tool 调用"
                hint="模型可能直接回答,而未调用任何工具"
              />
            )}
            {detail && detail.spans.length > 0 && (
              <SpanTree
                spans={detail.spans}
                selectedId={selectedSpanId}
                onSelect={(id) => setSelectedSpanId(id)}
                maxDurationMs={maxSpanMs}
              />
            )}
            {detail?.run.errorReason && (
              <div className="mt-3 px-3 py-2 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
                <span className="font-medium">run failed: </span>
                {detail.run.errorReason}
              </div>
            )}
          </div>
        </div>
      </section>

      <SpanDetailDrawer span={selectedSpan} onClose={() => setSelectedSpanId(null)} />
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5">
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 font-medium">{label}</div>
      <div className="mt-2 font-serif text-2xl text-ink-900 tabular-nums tracking-tightish">{value}</div>
      {hint && <div className="mt-1 text-[11px] text-ink-500">{hint}</div>}
    </div>
  );
}

function StatusBadge({ status }: { status: RunTrace['status'] | SpanLike['status'] }) {
  const palette =
    status === 'done' || status === 'ok'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : status === 'failed' || status === 'error'
      ? 'bg-red-50 text-red-700 border-red-200'
      : 'bg-amber-50 text-amber-700 border-amber-200';
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border font-medium ${palette}`}
    >
      {status}
    </span>
  );
}

function EmptyHint({
  title,
  hint,
  small,
}: {
  title: string;
  hint?: string;
  small?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center ${
        small ? 'py-8 px-3' : 'py-12 px-4'
      }`}
    >
      <div
        className="rounded-full bg-cream-100 border border-cream-300 flex items-center justify-center text-ink-400 mb-3"
        style={{ width: small ? 32 : 44, height: small ? 32 : 44 }}
        aria-hidden
      >
        <span className={small ? 'text-base' : 'text-lg'}>◦</span>
      </div>
      <div className={`text-ink-700 font-medium ${small ? 'text-xs' : 'text-sm'}`}>{title}</div>
      {hint && (
        <div className={`mt-1 text-ink-400 ${small ? 'text-[10px]' : 'text-xs'} max-w-xs`}>
          {hint}
        </div>
      )}
    </div>
  );
}
