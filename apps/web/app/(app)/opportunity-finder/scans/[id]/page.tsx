'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { request, ApiError, getToken } from '@/lib/api';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { createPollLoop } from '@/lib/poll-loop';
import { toast } from '@/components/ui/toast';
import { ScoreRadar } from '@/components/opportunity-finder/score-radar';
import {
  DataProvenanceBadge,
  DataProvenanceBanner,
} from '@/components/ui/data-provenance-badge';
import { extractProvenance, type Provenance } from '@/lib/provenance';

/**
 * 选品扫描详情 (Scan Detail) — Stream D 升级版
 *
 * 新增能力：
 *  - SSE 实时订阅 /opportunity-finder/scans/:id/stream（运行中）
 *  - 阶段进度条 (queued → intent → harvest → enrichment → cluster → score → reflection → brief → done)
 *  - 6 轴雷达图 (demand / competition / margin / trend / seasonality / barrier)
 *  - 分级 score badge (≥80 emerald, ≥65 ink, ≥50 amber, <50 rose) + confidence pill
 *  - 点击 niche 卡片打开 Drawer（brief / audit trail / forecast）
 *  - SSE 失败回退到 4s 轮询
 *
 * 风格：cream / ink / claude-orange tokens · Suspense 包外壳 · toast 反馈
 */

type ScanStatus = 'queued' | 'running' | 'done' | 'failed';

type Scan = {
  id: string;
  seedQuery: string | null;
  category: string | null;
  marketplace: string;
  status: ScanStatus;
  filters: any;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
};

type Niche = {
  id: string;
  scanId: string;
  label: string;
  asinIds: string[];
  scoreOverall: number;
  scoreDemand: number;
  scoreCompetition: number;
  scoreSeasonality: number;
  scoreBarrier: number;
  // 6-axis 扩展（后端 Stage E 接入后可填，缺失时回退）
  scoreMargin?: number | null;
  scoreTrend?: number | null;
  confidence?: number | null;
  scoreBreakdown?: Record<string, { value: number; rationale?: string }> | null;
  forecast?: Array<{ day: string; value: number }> | null;
  rationale: string;
  briefSnippet?: string | null;
};

type ScanDetail = {
  scan: Scan;
  niches: Niche[];
  snapshotCount: number;
};

type AsinSnapshot = {
  id: string;
  asin: string;
  title: string;
  bsr: number | null;
  priceCents: number | null;
  reviewCount: number | null;
  rating: number | null;
  estimatedRevenueCents: number | null;
};

// SSE 事件 (envelope: { scanId, tenantId, ts, stage, seq, payload })
type SseEvent = {
  scanId: string;
  tenantId?: string;
  ts: string;
  stage: PipelineStage;
  seq: number;
  payload?: any;
  // 后端在 `event:` 行写的事件名（通过 addEventListener 解析）
  name?: string;
};

const PIPELINE_STAGES = [
  'queued',
  'intent_normalize',
  'candidate_harvest',
  'enrichment_normalize',
  'niche_clustering',
  'six_axis_scoring',
  'reflection_critique',
  'brief_and_action',
  'done',
] as const;
type PipelineStage = (typeof PIPELINE_STAGES)[number];

const STAGE_LABELS: Record<PipelineStage, string> = {
  queued: '排队',
  intent_normalize: '意图归一',
  candidate_harvest: '候选采集',
  enrichment_normalize: '信息富化',
  niche_clustering: '聚类成 niche',
  six_axis_scoring: '六轴评分',
  reflection_critique: '反思校验',
  brief_and_action: '生成 brief',
  done: '完成',
};

export default function ScanDetailPage() {
  return (
    <Suspense fallback={null}>
      <ScanDetailInner />
    </Suspense>
  );
}

function ScanDetailInner() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const scanId = params?.id;

  const [data, setData] = useState<ScanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Provenance — opportunity_scan synthesizes ASIN/BSR/reviewCount via Math.random
  // when SP-API isn't bound. Stream B wraps the response in an envelope; we extract
  // it here defensively (undefined → no banner, graceful for legacy responses).
  const [provenance, setProvenance] = useState<Provenance | null>(null);

  // SSE state
  const [currentStage, setCurrentStage] = useState<PipelineStage>('queued');
  const [recentEvents, setRecentEvents] = useState<SseEvent[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const esRef = useRef<EventSource | null>(null);
  const loadRequests = useRef(createLatestRequestGuard());
  const pollFallbackRef = useRef<ReturnType<typeof createPollLoop> | null>(null);

  // Drawer state
  const [selectedNiche, setSelectedNiche] = useState<Niche | null>(null);

  // filter state
  const [minScore, setMinScore] = useState<number>(0);
  const [keyword, setKeyword] = useState<string>('');

  // elapsed timer (live)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!data) return;
    if (data.scan.status !== 'running' && data.scan.status !== 'queued') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [data]);

  const load = useCallback(async () => {
    if (!scanId) return;
    const ticket = loadRequests.current.begin();
    try {
      const res = await request<ScanDetail>(`/opportunity-finder/scans/${scanId}`, {
        signal: ticket.signal,
      });
      if (!loadRequests.current.isCurrent(ticket)) return;
      setData(res);
      // Surface provenance whenever Stream B has wrapped the payload.
      // We extract from the raw response, not the typed shape, so we don't
      // need a typegen pass when the backend ships the envelope.
      setProvenance(extractProvenance(res) ?? null);
      if (res.scan.status === 'done') setCurrentStage('done');
      else if (res.scan.status === 'failed') setCurrentStage('queued');
    } catch (e: any) {
      if (!loadRequests.current.isCurrent(ticket) || isAbortError(e)) return;
      if (e instanceof ApiError && e.status === 404) {
        toast.error('扫描不存在或无权访问');
        router.replace('/opportunity-finder');
        return;
      }
      if (!(e instanceof ApiError && e.status === 401)) {
        toast.error('加载扫描详情失败');
      }
    } finally {
      if (loadRequests.current.isCurrent(ticket)) setLoading(false);
      loadRequests.current.finish(ticket);
    }
  }, [scanId, router]);

  useEffect(() => {
    setLoading(true);
    setData(null);
    setProvenance(null);
    void load();
    return () => loadRequests.current.cancel();
  }, [load]);

  // ── SSE subscription ──────────────────────────────────────
  const startPollFallback = useCallback(() => {
    if (pollFallbackRef.current) return;
    const loop = createPollLoop(load, 4000);
    pollFallbackRef.current = loop;
    loop.start();
  }, [load]);

  const stopPollFallback = useCallback(() => {
    const loop = pollFallbackRef.current;
    pollFallbackRef.current = null;
    loop?.stop();
  }, []);

  const loadedScanId = data?.scan.id;
  const scanStatus = data?.scan.status;
  useEffect(() => {
    if (!scanStatus || !scanId || loadedScanId !== scanId) {
      stopPollFallback();
      return () => stopPollFallback();
    }
    if (scanStatus !== 'running' && scanStatus !== 'queued') {
      // closed states — make sure no SSE / poll lingering
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      stopPollFallback();
      setSseConnected(false);
      return () => stopPollFallback();
    }

    // open SSE
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      startPollFallback();
      return () => stopPollFallback();
    }
    const token = getToken();
    if (!token) {
      startPollFallback();
      return () => stopPollFallback();
    }

    const url = `/api/v1/opportunity-finder/scans/${scanId}/stream?access_token=${encodeURIComponent(token)}`;
    let es: EventSource;
    try {
      es = new EventSource(url);
    } catch {
      startPollFallback();
      return () => stopPollFallback();
    }
    let active = true;
    esRef.current = es;

    const handleEvent = (name: string) => (msg: MessageEvent) => {
      if (!active) return;
      try {
        const parsed = JSON.parse(msg.data) as SseEvent;
        parsed.name = name;
        const stage = (parsed.stage ?? inferStageFromName(name)) as PipelineStage;
        if (stage && PIPELINE_STAGES.includes(stage)) {
          setCurrentStage(stage);
        }
        setRecentEvents((prev) => {
          const next = [{ ...parsed, stage }, ...prev];
          return next.slice(0, 8);
        });
        if (name === 'opportunity.scan.done' || stage === 'done') {
          // pull final data
          void load();
        }
        if (name === 'opportunity.scan.failed') {
          void load();
          toast.error('扫描失败');
        }
      } catch {
        /* ignore malformed */
      }
    };

    es.onopen = () => {
      if (!active) return;
      setSseConnected(true);
      stopPollFallback();
    };

    es.onerror = () => {
      if (!active) return;
      setSseConnected(false);
      // EventSource auto-reconnects; if it dies persistently (404/closed), spin up poll
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        if (esRef.current === es) esRef.current = null;
        startPollFallback();
        toast.error('实时流断开，已切换为轮询');
      }
    };

    // listen for all known event names
    const eventNames = [
      'opportunity.scan.queued',
      'opportunity.intent.normalized',
      'opportunity.candidate.harvested',
      'opportunity.enrichment.normalized',
      'opportunity.niche.clustered',
      'opportunity.score.computed',
      'opportunity.reflection.critiqued',
      'opportunity.brief.generated',
      'opportunity.scan.done',
      'opportunity.scan.failed',
    ];
    const handlers: Array<[string, (msg: MessageEvent) => void]> = [];
    for (const n of eventNames) {
      const h = handleEvent(n);
      es.addEventListener(n, h);
      handlers.push([n, h]);
    }
    // fallback unnamed 'message'
    es.onmessage = handleEvent('message');

    return () => {
      active = false;
      for (const [n, h] of handlers) es.removeEventListener(n, h);
      es.onopen = null;
      es.onerror = null;
      es.onmessage = null;
      es.close();
      if (esRef.current === es) esRef.current = null;
      stopPollFallback();
      setSseConnected(false);
    };
  }, [loadedScanId, scanStatus, scanId, load, startPollFallback, stopPollFallback]);

  // ── actions ──
  const rerun = useCallback(async () => {
    if (!scanId || running) return;
    setRunning(true);
    try {
      await request(`/opportunity-finder/scans/${scanId}/run`, { method: 'POST' });
      toast.success('已触发重跑');
      setRecentEvents([]);
      setCurrentStage('queued');
      await load();
    } catch (e: any) {
      toast.error(e?.message ?? '重跑失败');
    } finally {
      setRunning(false);
    }
  }, [scanId, running, load]);

  const exportCsv = useCallback(async () => {
    if (!scanId || !data || exporting) return;
    setExporting(true);
    try {
      const res = await request<{ items: AsinSnapshot[]; nextCursor: string | null }>(
        `/opportunity-finder/asin-snapshots?scanId=${scanId}&limit=200`,
      );
      const niches = data.niches;
      const asinToNiche: Record<string, string> = {};
      for (const n of niches) {
        for (const asin of n.asinIds ?? []) {
          if (!asinToNiche[asin]) asinToNiche[asin] = n.label;
        }
      }
      const rows: string[][] = [
        ['ASIN', '标题', 'Niche', 'BSR', '价格 USD', '评论数', '评分', '估算月营收 USD'],
      ];
      for (const s of res.items) {
        rows.push([
          s.asin,
          (s.title ?? '').replace(/[\r\n]+/g, ' '),
          asinToNiche[s.asin] ?? '',
          s.bsr == null ? '' : String(s.bsr),
          s.priceCents == null ? '' : (s.priceCents / 100).toFixed(2),
          s.reviewCount == null ? '' : String(s.reviewCount),
          s.rating == null ? '' : String(s.rating),
          s.estimatedRevenueCents == null ? '' : (s.estimatedRevenueCents / 100).toFixed(0),
        ]);
      }
      const csv = rows
        .map((r) =>
          r
            .map((cell) => {
              const v = String(cell ?? '');
              return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
            })
            .join(','),
        )
        .join('\n');
      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const subject = data.scan.seedQuery || data.scan.category || 'scan';
      const ts = new Date().toISOString().slice(0, 10);
      a.download = `opportunity-${subject}-${ts}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`已导出 ${res.items.length} 条 ASIN`);
    } catch (e: any) {
      toast.error(e?.message ?? '导出失败');
    } finally {
      setExporting(false);
    }
  }, [scanId, data, exporting]);

  // filtered niches
  const visibleNiches = useMemo(() => {
    if (!data) return [];
    const kw = keyword.trim().toLowerCase();
    return data.niches.filter((n) => {
      if (n.scoreOverall * 100 < minScore) return false;
      if (kw && !`${n.label} ${n.rationale ?? ''}`.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [data, minScore, keyword]);

  if (loading && !data) {
    return (
      <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
        <div className="h-8 w-40 bg-cream-200 rounded mb-4 animate-pulse" />
        <div className="h-32 bg-white border border-cream-400 rounded-2xl mb-6 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-72 bg-white border border-cream-400 rounded-2xl animate-pulse" />
          ))}
        </div>
      </main>
    );
  }

  if (!data) return null;

  const { scan, niches, snapshotCount } = data;
  const subject = scan.seedQuery || scan.category || '(未命名)';
  const isLive = scan.status === 'running' || scan.status === 'queued';

  const elapsed = (() => {
    const start = scan.startedAt ?? scan.createdAt;
    if (!start) return null;
    const end = scan.finishedAt ? new Date(scan.finishedAt).getTime() : now;
    const ms = end - new Date(start).getTime();
    if (ms < 0) return null;
    if (ms < 1000) return '<1s';
    if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
    if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
    return `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
  })();

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-xs text-ink-500">
        <Link href="/opportunity-finder" className="hover:text-claude-orange">
          选品机会发现
        </Link>
        <span className="text-ink-300">/</span>
        <span className="text-ink-700 truncate">{subject}</span>
      </div>

      {/* provenance banner — sticky page-level callout for synthetic / demo scans */}
      <DataProvenanceBanner
        provenance={provenance}
        action={
          provenance?.source === 'synthetic' || provenance?.source === 'seeded_demo' ? (
            <Link
              href="/settings/integrations"
              className="text-[12px] font-medium text-claude-orange hover:text-claude-700 underline underline-offset-2"
            >
              绑定 Amazon →
            </Link>
          ) : null
        }
      />

      {/* header */}
      <ScanHeader
        scan={scan}
        nicheCount={niches.length}
        snapshotCount={snapshotCount}
        elapsed={elapsed}
        provenance={provenance}
      />

      {/* live progress strip (only while running/queued) */}
      {isLive && (
        <section className="mt-6">
          <ProgressStrip
            currentStage={currentStage}
            sseConnected={sseConnected}
            recentEvents={recentEvents}
          />
        </section>
      )}

      {/* toolbar */}
      <div className="mt-6 mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-3 flex-wrap">
          <div>
            <div className="text-[10px] text-ink-500 uppercase tracking-eyebrow mb-1">最低综合分</div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={minScore}
                onChange={(e) => setMinScore(Number(e.target.value))}
                className="w-44 accent-claude-orange"
              />
              <span className="text-xs text-ink-700 font-mono w-8 text-right">{minScore}</span>
            </div>
          </div>
          <div>
            <div className="text-[10px] text-ink-500 uppercase tracking-eyebrow mb-1">关键词</div>
            <input
              type="search"
              placeholder="过滤 niche..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              className="w-44 px-3 py-1.5 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 placeholder:text-ink-400 focus:outline-none focus:shadow-ringClaude"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            disabled={exporting || snapshotCount === 0}
            className="inline-flex items-center px-3 py-2 bg-white hover:bg-cream-50 border border-cream-400 text-xs text-ink-700 rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {exporting ? '导出中…' : '导出 CSV'}
          </button>
          <button
            type="button"
            onClick={rerun}
            disabled={running || isLive}
            className="inline-flex items-center px-3 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {running ? '触发中…' : '重跑扫描 ↻'}
          </button>
        </div>
      </div>

      {/* niches grid */}
      <section>
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">
            发现的 niche
            <span className="ml-2 text-xs text-ink-500 font-sans font-normal">
              {visibleNiches.length}/{niches.length}
            </span>
          </h2>
        </div>

        {niches.length === 0 ? (
          <EmptyNiches status={scan.status} />
        ) : visibleNiches.length === 0 ? (
          <div className="bg-white border border-cream-400 rounded-2xl p-10 text-center">
            <div className="text-3xl mb-2" aria-hidden>
              ⌕
            </div>
            <div className="font-serif text-base text-ink-900 mb-1">当前过滤下没有 niche</div>
            <button
              onClick={() => {
                setMinScore(0);
                setKeyword('');
              }}
              className="mt-3 text-xs text-claude-orange hover:text-claude-600 underline underline-offset-2"
            >
              清除过滤
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {visibleNiches.map((n) => (
              <NicheCardSix
                key={n.id}
                niche={n}
                onOpen={() => setSelectedNiche(n)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Drawer */}
      {selectedNiche && (
        <NicheDrawer niche={selectedNiche} onClose={() => setSelectedNiche(null)} />
      )}
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function ScanHeader({
  scan,
  nicheCount,
  snapshotCount,
  elapsed,
  provenance,
}: {
  scan: Scan;
  nicheCount: number;
  snapshotCount: number;
  elapsed: string | null;
  provenance?: Provenance | null;
}) {
  const subject = scan.seedQuery || scan.category || '(未命名)';

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-1">
            Scan Detail
          </div>
          <h1 className="font-sans text-2xl text-ink-900 tracking-tightish truncate font-semibold">{subject}</h1>
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <MarketplaceBadge marketplace={scan.marketplace} />
            <StatusPill status={scan.status} />
            {provenance && (
              <DataProvenanceBadge provenance={provenance} size="md" hideWhenReal />
            )}
            {elapsed && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full bg-cream-100 border border-cream-300 text-ink-600 font-mono">
                ⏱ {elapsed}
              </span>
            )}
            <span className="text-[11px] text-ink-400">·</span>
            <span className="text-[11px] text-ink-500">
              创建 {new Date(scan.createdAt).toLocaleString('zh-CN')}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Stat label="Niche" value={nicheCount} />
          <Stat label="ASIN" value={snapshotCount} />
          <Stat label="过滤" value={Object.keys(scan.filters ?? {}).length || '—'} />
        </div>
      </div>
    </div>
  );
}

function MarketplaceBadge({ marketplace }: { marketplace: string }) {
  // flag-ish prefix
  const flag =
    marketplace === 'US' ? '🇺🇸' :
    marketplace === 'JP' ? '🇯🇵' :
    marketplace === 'UK' ? '🇬🇧' :
    marketplace === 'DE' ? '🇩🇪' :
    marketplace === 'FR' ? '🇫🇷' :
    '🌐';
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full bg-cream-100 border border-cream-300 text-ink-700 font-medium">
      <span aria-hidden>{flag}</span>
      <span>{marketplace}</span>
    </span>
  );
}

function StatusPill({ status }: { status: ScanStatus }) {
  const palette =
    status === 'done'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : status === 'failed'
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : status === 'running'
      ? 'bg-claude-50 text-claude-700 border-claude-200'
      : 'bg-amber-50 text-amber-700 border-amber-200';
  const label =
    status === 'done'
      ? '完成'
      : status === 'failed'
      ? '失败'
      : status === 'running'
      ? '运行中'
      : '排队中';
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full border font-medium ${palette}`}
    >
      {status === 'running' && (
        <span className="relative inline-flex w-1.5 h-1.5">
          <span className="absolute inline-flex w-full h-full rounded-full bg-claude-orange opacity-75 animate-ping" />
          <span className="relative inline-flex w-1.5 h-1.5 rounded-full bg-claude-orange" />
        </span>
      )}
      {label}
    </span>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="bg-cream-50 border border-cream-200 rounded-lg px-3 py-2 text-center min-w-[64px]">
      <div className="font-serif text-lg text-ink-900 leading-tight">{value}</div>
      <div className="text-[10px] text-ink-500 uppercase tracking-eyebrow mt-0.5">{label}</div>
    </div>
  );
}

/* ─── Live Progress Strip ────────────────────────────── */

function ProgressStrip({
  currentStage,
  sseConnected,
  recentEvents,
}: {
  currentStage: PipelineStage;
  sseConnected: boolean;
  recentEvents: SseEvent[];
}) {
  const currentIdx = PIPELINE_STAGES.indexOf(currentStage);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 shadow-soft">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange">
            Pipeline progress
          </div>
          <h3 className="font-serif text-base text-ink-900 tracking-tightish mt-0.5">
            {STAGE_LABELS[currentStage] ?? currentStage} 中…
          </h3>
        </div>
        <ConnectionDot connected={sseConnected} />
      </div>

      {/* stages strip */}
      <div className="flex items-stretch gap-1 overflow-x-auto pb-1">
        {PIPELINE_STAGES.map((stage, idx) => {
          const isActive = idx === currentIdx;
          const isDone = idx < currentIdx;
          const isPending = idx > currentIdx;
          return (
            <div
              key={stage}
              className={[
                'flex-1 min-w-[80px] px-2 py-2 rounded-md border text-center transition-all',
                isActive
                  ? 'border-claude-orange bg-claude-50 text-claude-700 shadow-soft ring-1 ring-claude-orange/30'
                  : isDone
                  ? 'border-emerald-200 bg-emerald-50/60 text-emerald-700'
                  : 'border-cream-300 bg-cream-50 text-ink-400',
              ].join(' ')}
              title={stage}
            >
              <div className="text-[10px] font-mono leading-tight">
                {isDone ? '✓' : isActive ? '●' : idx + 1}
              </div>
              <div className="text-[10px] mt-1 leading-tight truncate">
                {STAGE_LABELS[stage]}
              </div>
              {isActive && (
                <div className="mt-1.5 h-0.5 bg-claude-orange rounded animate-pulse" />
              )}
            </div>
          );
        })}
      </div>

      {/* recent events */}
      {recentEvents.length > 0 && (
        <div className="mt-4 border-t border-cream-200 pt-3">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-2">
            最近事件 · 共 {recentEvents.length}
          </div>
          <ul className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {recentEvents.map((evt, i) => (
              <li key={`${evt.ts}-${i}`} className="flex items-start gap-2 text-[11px]">
                <span className="text-ink-400 font-mono shrink-0 w-16">
                  {new Date(evt.ts).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
                <span
                  className={[
                    'shrink-0 px-1.5 py-0 rounded border text-[10px] font-medium',
                    i === 0
                      ? 'bg-claude-50 border-claude-200 text-claude-700'
                      : 'bg-cream-50 border-cream-300 text-ink-500',
                  ].join(' ')}
                >
                  {STAGE_LABELS[evt.stage] ?? evt.stage}
                </span>
                <span className="text-ink-600 truncate flex-1">
                  {summarizeEvent(evt)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ConnectionDot({ connected }: { connected: boolean }) {
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2 py-0.5 text-[10px] rounded-full border font-medium',
        connected
          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
          : 'bg-amber-50 border-amber-200 text-amber-700',
      ].join(' ')}
    >
      <span
        className={[
          'inline-block w-1.5 h-1.5 rounded-full',
          connected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse',
        ].join(' ')}
      />
      {connected ? 'SSE live' : 'polling'}
    </span>
  );
}

/* ─── 6-axis Niche Card ──────────────────────────────── */

function NicheCardSix({ niche, onOpen }: { niche: Niche; onOpen: () => void }) {
  const pct = Math.round((niche.scoreOverall ?? 0) * 100);
  const tone = scoreTierClasses(pct);
  const asinCount = Array.isArray(niche.asinIds) ? niche.asinIds.length : 0;

  const radarDims = useMemo(
    () => [
      { key: 'demand', label: '需求', value: pctOf(niche.scoreDemand) },
      { key: 'competition', label: '竞争', value: pctOf(niche.scoreCompetition) },
      { key: 'margin', label: '毛利', value: pctOf(niche.scoreMargin ?? 0) },
      { key: 'trend', label: '趋势', value: pctOf(niche.scoreTrend ?? 0) },
      { key: 'seasonality', label: '季节', value: pctOf(niche.scoreSeasonality) },
      { key: 'barrier', label: '壁垒', value: pctOf(niche.scoreBarrier) },
    ],
    [niche],
  );

  const conf = niche.confidence;
  const snippet = (niche.briefSnippet || niche.rationale || '').trim();

  return (
    <button
      type="button"
      onClick={onOpen}
      className="group relative bg-white border border-cream-400 rounded-2xl p-5 text-left flex flex-col hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 transition-all duration-200 w-full"
    >
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="min-w-0 flex-1">
          <div className="font-serif text-base text-ink-900 truncate tracking-tightish" title={niche.label}>
            {niche.label}
          </div>
          <div className="text-[11px] text-ink-500 mt-0.5 flex items-center gap-2">
            <span>{asinCount} ASIN</span>
            {conf != null && (
              <>
                <span className="text-ink-300">·</span>
                <ConfidenceBadge value={conf} />
              </>
            )}
          </div>
        </div>
        <div
          className={[
            'w-12 h-12 rounded-xl border flex flex-col items-center justify-center font-serif shrink-0',
            tone,
          ].join(' ')}
          title={`综合分 ${pct}/100`}
        >
          <div className="text-base leading-none">{pct}</div>
          <div className="text-[9px] uppercase tracking-wider opacity-70 mt-0.5">score</div>
        </div>
      </div>

      <div className="flex items-center justify-center bg-cream-50 border border-cream-200 rounded-lg py-2 my-1">
        <ScoreRadar dimensions={radarDims} size={168} color="#9383BC" rings={3} labelSize={9} />
      </div>

      {snippet && (
        <p className="mt-3 text-[12px] text-ink-600 line-clamp-2 leading-relaxed">{snippet}</p>
      )}

      <div className="mt-3 flex items-center justify-between text-[11px] text-ink-400 group-hover:text-claude-orange transition-colors">
        <Link
          href={`/opportunity-finder/niches/${niche.id}`}
          onClick={(e) => e.stopPropagation()}
          className="hover:underline underline-offset-2"
        >
          查看详情 →
        </Link>
        <span aria-hidden>展开 brief ⤢</span>
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </button>
  );
}

function ConfidenceBadge({ value }: { value: number }) {
  // value 0..1
  const tier =
    value >= 0.75 ? 'high' : value >= 0.45 ? 'med' : 'low';
  const palette =
    tier === 'high'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : tier === 'med'
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-rose-50 text-rose-700 border-rose-200';
  const label = tier === 'high' ? '高置信' : tier === 'med' ? '中置信' : '低置信';
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0 text-[10px] rounded-full border font-medium ${palette}`}
      title={`confidence = ${value.toFixed(2)}`}
    >
      {label}
    </span>
  );
}

/* ─── Drawer ─────────────────────────────────────────── */

function NicheDrawer({ niche, onClose }: { niche: Niche; onClose: () => void }) {
  // close on ESC
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  // load latest brief + snapshots via /niches/:id when drawer opens
  const [extra, setExtra] = useState<{
    latestBrief?: any;
    latestSnapshot?: any;
    competitors?: AsinSnapshot[];
  } | null>(null);
  const [loadingExtra, setLoadingExtra] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingExtra(true);
      try {
        const res = await request<{
          niche: Niche;
          latestBrief?: any;
          latestSnapshot?: any;
          competitors?: AsinSnapshot[];
        }>(`/opportunity-finder/niches/${niche.id}`);
        if (!cancelled) setExtra(res);
      } catch {
        /* silent — drawer can still render with niche fields */
      } finally {
        if (!cancelled) setLoadingExtra(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [niche.id]);

  const pct = Math.round((niche.scoreOverall ?? 0) * 100);
  const tone = scoreTierClasses(pct);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Niche detail: ${niche.label}`}
    >
      {/* backdrop */}
      <div
        className="absolute inset-0 bg-ink-900/40 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      {/* panel */}
      <div className="relative w-full sm:max-w-xl bg-cream-50 border-l border-cream-300 shadow-lift overflow-y-auto animate-fade-up">
        {/* header */}
        <div className="sticky top-0 z-10 bg-cream-50/95 backdrop-blur border-b border-cream-300 px-6 py-4 flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium">
              Niche detail
            </div>
            <h2 className="font-serif text-xl text-ink-900 tracking-tightish truncate">
              {niche.label}
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div
              className={[
                'w-12 h-12 rounded-xl border flex flex-col items-center justify-center font-serif',
                tone,
              ].join(' ')}
            >
              <div className="text-base leading-none">{pct}</div>
              <div className="text-[9px] uppercase tracking-wider opacity-70 mt-0.5">score</div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-1 text-ink-500 hover:text-ink-900 hover:bg-cream-200 rounded-md"
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="px-6 py-5 space-y-6">
          {/* Brief section */}
          <section>
            <SectionTitle>客户画像与 Brief</SectionTitle>
            {loadingExtra ? (
              <div className="h-20 bg-white border border-cream-300 rounded-xl animate-pulse" />
            ) : extra?.latestBrief ? (
              <BriefBlock brief={extra.latestBrief} />
            ) : niche.rationale ? (
              <div className="bg-white border border-cream-300 rounded-xl p-4 text-sm text-ink-700 leading-relaxed">
                {niche.rationale}
              </div>
            ) : (
              <div className="bg-cream-100 border border-cream-300 border-dashed rounded-xl p-4 text-xs text-ink-500 text-center">
                暂无 brief，可在 niche 详情页 "生成 brief"
              </div>
            )}
          </section>

          {/* Audit trail */}
          <section>
            <SectionTitle>评分 audit · per-axis</SectionTitle>
            <AuditTrail niche={niche} />
          </section>

          {/* Forecast */}
          <section>
            <SectionTitle>分数趋势预测</SectionTitle>
            <ForecastChart niche={niche} />
          </section>

          {/* CTA */}
          <div className="pt-2">
            <Link
              href={`/opportunity-finder/niches/${niche.id}`}
              className="block w-full text-center px-4 py-2.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
            >
              打开完整 Niche 详情 →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-2">
      {children}
    </div>
  );
}

function BriefBlock({ brief }: { brief: any }) {
  const blocks: Array<[string, any]> = [
    ['客户画像', brief.avatar],
    ['核心痛点', brief.painPoints],
    ['竞品弱点', brief.competitorWeaknesses],
    ['推荐 USP', brief.recommendedUSPs],
  ];
  return (
    <div className="space-y-3">
      {blocks.map(([title, raw]) => {
        if (raw == null) return null;
        const text =
          typeof raw === 'string'
            ? raw
            : Array.isArray(raw)
            ? raw.map(String).filter(Boolean).join(' · ')
            : JSON.stringify(raw);
        if (!text) return null;
        return (
          <div key={title} className="bg-white border border-cream-300 rounded-xl p-4">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
              {title}
            </div>
            <div className="text-sm text-ink-700 leading-relaxed whitespace-pre-line">{text}</div>
          </div>
        );
      })}
    </div>
  );
}

function AuditTrail({ niche }: { niche: Niche }) {
  // Prefer niche.scoreBreakdown (LLM-supplied per-axis rationale).
  // Fallback to derived rows from scoreDemand/Competition/...
  const fromBreakdown = niche.scoreBreakdown
    ? Object.entries(niche.scoreBreakdown).map(([axis, info]) => ({
        axis,
        value: info?.value ?? 0,
        rationale: info?.rationale ?? '',
      }))
    : null;

  const fallback: Array<{ axis: string; value: number; rationale: string }> = [
    { axis: 'demand', value: niche.scoreDemand, rationale: '基于 ASIN BSR + 评论增速' },
    { axis: 'competition', value: niche.scoreCompetition, rationale: '前 30 ASIN 评分分布' },
    { axis: 'margin', value: niche.scoreMargin ?? 0, rationale: '估算单位毛利 (price - landed)' },
    { axis: 'trend', value: niche.scoreTrend ?? 0, rationale: '近 30 天搜索/营收斜率' },
    { axis: 'seasonality', value: niche.scoreSeasonality, rationale: '季节波动方差' },
    { axis: 'barrier', value: niche.scoreBarrier, rationale: '准入门槛 (品牌/合规/工具)' },
  ];

  const rows = fromBreakdown ?? fallback;

  return (
    <div className="bg-white border border-cream-300 rounded-xl divide-y divide-cream-200">
      {rows.map((r) => {
        const pct = Math.max(0, Math.min(100, Math.round((r.value ?? 0) * 100)));
        return (
          <div key={r.axis} className="px-4 py-3">
            <div className="flex items-center justify-between mb-1.5">
              <div className="text-xs text-ink-700 font-medium">{axisLabel(r.axis)}</div>
              <div className="text-xs text-ink-900 font-mono">{pct}</div>
            </div>
            <div className="h-1 bg-cream-200 rounded-full overflow-hidden mb-1.5">
              <div
                className="h-full bg-claude-orange rounded-full"
                style={{ width: `${pct}%` }}
              />
            </div>
            {r.rationale && (
              <p className="text-[11px] text-ink-500 leading-relaxed">{r.rationale}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ForecastChart({ niche }: { niche: Niche }) {
  const pts = useMemo(() => {
    if (Array.isArray(niche.forecast) && niche.forecast.length > 0) {
      return niche.forecast.map((p) => ({
        day: p.day,
        value: Math.max(0, Math.min(100, Math.round((p.value ?? 0) * 100))),
      }));
    }
    // synthesize a 30d projection from current score with mild jitter
    const base = (niche.scoreOverall ?? 0) * 100;
    const trend = (niche.scoreTrend ?? 0.5) - 0.5; // -0.5..+0.5
    return Array.from({ length: 30 }, (_, i) => {
      const drift = trend * i * 0.6;
      const wobble = Math.sin(i / 3) * 2.5;
      const v = Math.max(0, Math.min(100, Math.round(base + drift + wobble)));
      return { day: `D+${i}`, value: v };
    });
  }, [niche]);

  if (pts.length === 0) {
    return (
      <div className="bg-cream-100 border border-cream-300 border-dashed rounded-xl p-4 text-xs text-ink-500 text-center">
        暂无预测数据
      </div>
    );
  }

  const w = 480;
  const h = 120;
  const pad = 16;
  const maxV = 100;
  const stepX = (w - pad * 2) / Math.max(1, pts.length - 1);
  const xy = pts.map((p, i) => [pad + i * stepX, h - pad - (p.value / maxV) * (h - pad * 2)]);
  const linePath = xy.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${xy[xy.length - 1][0].toFixed(1)} ${h - pad} L ${pad} ${h - pad} Z`;

  return (
    <div className="bg-white border border-cream-300 rounded-xl p-3">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} role="img" aria-label="score forecast">
        {/* grid */}
        {[0.25, 0.5, 0.75].map((g) => {
          const y = pad + (h - pad * 2) * (1 - g);
          return (
            <line
              key={g}
              x1={pad}
              y1={y}
              x2={w - pad}
              y2={y}
              stroke="#E7E2D5"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          );
        })}
        <path d={areaPath} fill="rgba(15, 143, 111, 0.15)" />
        <path d={linePath} fill="none" stroke="#9383BC" strokeWidth={1.6} />
        {/* endpoints */}
        {xy.length > 0 && (
          <>
            <circle cx={xy[0][0]} cy={xy[0][1]} r={2.5} fill="#9383BC" />
            <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r={3} fill="#9383BC" />
          </>
        )}
      </svg>
      <div className="flex items-center justify-between text-[10px] text-ink-500 px-1">
        <span>{pts[0]?.day ?? ''}</span>
        <span>预计 30 天</span>
        <span>{pts[pts.length - 1]?.day ?? ''}</span>
      </div>
    </div>
  );
}

function EmptyNiches({ status }: { status: ScanStatus }) {
  if (status === 'failed') {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-12 text-center">
        <div className="text-3xl mb-2" aria-hidden>
          !
        </div>
        <div className="font-serif text-base text-rose-700 mb-1">扫描失败</div>
        <div className="text-xs text-rose-600">请尝试重跑或联系管理员</div>
      </div>
    );
  }
  if (status === 'done') {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
        <div className="text-3xl mb-2" aria-hidden>
          ◎
        </div>
        <div className="font-serif text-base text-ink-900 mb-1">没挖到符合条件的 niche</div>
        <div className="text-xs text-ink-500">试试放宽过滤条件后重跑</div>
      </div>
    );
  }
  return (
    <div className="bg-cream-50 border border-cream-200 rounded-2xl p-12 text-center">
      <div className="inline-flex w-8 h-8 mb-3 border-2 border-claude-orange border-t-transparent rounded-full animate-spin" />
      <div className="font-serif text-base text-ink-900 mb-1">AI 正在分析中…</div>
      <div className="text-xs text-ink-500">完成后会自动刷新</div>
    </div>
  );
}

/* ──────────────── helpers ──────────────── */

function pctOf(v: number | null | undefined): number {
  if (v == null || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, Math.round(v * 100)));
}

function scoreTierClasses(pct: number): string {
  if (pct >= 80) return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (pct >= 65) return 'bg-ink-100 text-ink-800 border-ink-300';
  if (pct >= 50) return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-rose-50 text-rose-700 border-rose-200';
}

function axisLabel(axis: string): string {
  return (
    {
      demand: '需求 Demand',
      competition: '竞争 Competition',
      margin: '毛利 Margin',
      trend: '趋势 Trend',
      seasonality: '季节性 Seasonality',
      barrier: '壁垒 Barrier',
      total: '综合 Total',
    } as Record<string, string>
  )[axis] ?? axis;
}

function inferStageFromName(name: string): PipelineStage | null {
  if (name.includes('queued')) return 'queued';
  if (name.includes('intent')) return 'intent_normalize';
  if (name.includes('candidate') || name.includes('harvest')) return 'candidate_harvest';
  if (name.includes('enrichment')) return 'enrichment_normalize';
  if (name.includes('cluster')) return 'niche_clustering';
  if (name.includes('score')) return 'six_axis_scoring';
  if (name.includes('reflection') || name.includes('critique')) return 'reflection_critique';
  if (name.includes('brief')) return 'brief_and_action';
  if (name.includes('done')) return 'done';
  return null;
}

function summarizeEvent(evt: SseEvent): string {
  const p = evt.payload ?? {};
  // best-effort short summary
  if (typeof p === 'string') return p;
  if (p.message) return String(p.message);
  if (p.label) return `${p.label}${p.scoreOverall != null ? ` · score=${Math.round(p.scoreOverall * 100)}` : ''}`;
  if (p.nicheCount != null) return `${p.nicheCount} niche`;
  if (p.candidateCount != null) return `${p.candidateCount} 候选`;
  if (p.asinCount != null) return `${p.asinCount} ASIN`;
  if (p.note) return String(p.note);
  // last resort: show event name
  return evt.name ?? evt.stage;
}
