'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { request, ApiError } from '@/lib/api';
import { toast } from '@/components/ui/toast';

/**
 * 选品机会发现 - 总览 Dashboard
 *
 * 顶级一屏概览：
 *  - PageHeader + KPI chips
 *  - KPI 卡（4 张）：niches 总数 / 高分 niches / Watchlist / 7 日扫描
 *  - 今日推荐 niches（4 张，含雷达 mini 图）
 *  - 最近扫描 ⟷ Watchlist 分栏
 *  - 底部大 CTA "开始新扫描"
 *
 * 与 OF-BACK 联调依赖：
 *   GET /opportunity-finder/scans?limit=20         （已存在）
 *   GET /opportunity-finder/watchlist?limit=20     （OF-BACK 新增）
 *   GET /opportunity-finder/niches/:id/snapshots   （OF-BACK 新增，用于 score delta）
 *
 * 风格遵循 /settings/integrations: cream / ink / claude-orange tokens、Suspense 外壳、toast、空态友好。
 */

type ScanStatus = 'queued' | 'running' | 'done' | 'failed';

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
  rationale: string;
  briefSnippet?: string;
};

type Scan = {
  id: string;
  seedQuery: string | null;
  category: string | null;
  marketplace: string;
  status: ScanStatus;
  createdAt: string;
  finishedAt: string | null;
  topNiches?: Niche[];
};

type WatchlistEntry = {
  id: string;
  nicheId: string;
  nicheLabel: string;
  scoreOverall: number;
  scorePrevious?: number | null;
  addedAt: string;
  asinCount: number;
};

type StatsResponse = {
  totalNiches: number;
  highScoreNiches: number;
  watchlistCount: number;
  scans7d: number;
  avgScore: number; // 0..1
  recentNiches: Array<{
    id: string;
    label: string;
    scoreOverall: number;
    scanId: string;
  }>;
};

export default function OpportunityFinderPage() {
  return (
    <Suspense fallback={null}>
      <OverviewInner />
    </Suspense>
  );
}

function OverviewInner() {
  const [scans, setScans] = useState<Scan[]>([]);
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>([]);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [watchlistAvailable, setWatchlistAvailable] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [scansRes, watchRes, statsRes] = await Promise.allSettled([
        request<{ items: Scan[] }>('/opportunity-finder/scans?limit=20'),
        request<{ items: WatchlistEntry[] }>('/opportunity-finder/watchlist?limit=20'),
        request<StatsResponse>('/opportunity-finder/stats'),
      ]);

      if (scansRes.status === 'fulfilled') {
        setScans(scansRes.value.items ?? []);
      } else {
        const e = scansRes.reason;
        if (!(e instanceof ApiError && e.status === 401)) {
          toast.error('加载扫描记录失败');
        }
      }

      if (watchRes.status === 'fulfilled') {
        setWatchlist(watchRes.value.items ?? []);
        setWatchlistAvailable(true);
      } else {
        const e = watchRes.reason;
        // 404/未上线时静默降级，不打扰用户
        if (e instanceof ApiError && (e.status === 404 || e.status === 501)) {
          setWatchlistAvailable(false);
        } else if (!(e instanceof ApiError && e.status === 401)) {
          // 其他真实错误也降级，但记一条 toast
          setWatchlistAvailable(false);
        }
      }

      // /stats 是 KPI 真源；404/未上线时静默降级到客户端聚合
      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value);
      } else {
        setStats(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // ── 派生指标 ──
  // 客户端聚合作为 /stats 不可用时的兜底
  const allNiches = useMemo(() => {
    const out: Niche[] = [];
    for (const s of scans) {
      if (s.topNiches) out.push(...s.topNiches);
    }
    return out;
  }, [scans]);

  // KPI 优先用 /stats 的服务端聚合, 缺失时回退到 scans[].topNiches 聚合
  const totalNiches = stats?.totalNiches ?? allNiches.length;

  const highScoreCount =
    stats?.highScoreNiches ??
    allNiches.filter((n) => n.scoreOverall * 100 >= 80).length;

  const scans7d = useMemo(() => {
    if (stats) return stats.scans7d;
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return scans.filter((s) => new Date(s.createdAt).getTime() >= cutoff).length;
  }, [scans, stats]);

  const avgScore = useMemo(() => {
    if (stats) return Math.round((stats.avgScore ?? 0) * 100);
    if (!allNiches.length) return 0;
    const sum = allNiches.reduce((a, n) => a + n.scoreOverall, 0);
    return Math.round((sum / allNiches.length) * 100);
  }, [allNiches, stats]);

  // Watchlist 数量同样优先用 /stats 的服务端聚合
  const watchlistCount = stats?.watchlistCount ?? watchlist.length;

  // 今日推荐：优先用 /stats.recentNiches (服务端按 scoreOverall desc 排序),
  // 客户端再补齐 4 维分数(stats 只返回 scoreOverall+label, 雷达图需要四维).
  // 没 /stats 时回退到 scans[].topNiches 聚合.
  const recommended = useMemo(() => {
    if (stats && stats.recentNiches.length > 0) {
      // 建一个 label→四维分数的索引(用 scans 的 topNiches 凑数, 否则四维为 0)
      const byId = new Map<string, Niche>();
      for (const s of scans) {
        for (const n of s.topNiches ?? []) byId.set(n.id, n);
      }
      return stats.recentNiches.slice(0, 4).map((r): Niche => {
        const full = byId.get(r.id);
        return (
          full ?? {
            id: r.id,
            scanId: r.scanId,
            label: r.label,
            asinIds: [],
            scoreOverall: r.scoreOverall,
            scoreDemand: 0,
            scoreCompetition: 0,
            scoreSeasonality: 0,
            scoreBarrier: 0,
            rationale: '',
          }
        );
      });
    }
    return [...allNiches]
      .sort((a, b) => b.scoreOverall - a.scoreOverall)
      .slice(0, 4);
  }, [allNiches, scans, stats]);

  const recentScans = useMemo(() => scans.slice(0, 5), [scans]);
  const recentWatchlist = useMemo(() => watchlist.slice(0, 5), [watchlist]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* ── PageHeader ── */}
      <div className="mb-10">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Opportunity Finder
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">选品机会发现</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          AI 扫描 · 自动聚类 niche · 四维评分 · 一键转 Watchlist —— 你的选品总览面板
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-2 text-[11px]">
          <HeaderChip label="扫描数" value={scans.length} tone="neutral" />
          <span className="text-ink-300">·</span>
          <HeaderChip label="Niches" value={totalNiches} tone="success" />
          <span className="text-ink-300">·</span>
          <HeaderChip label="Watchlist" value={watchlistCount} tone="warn" />
          <span className="text-ink-300">·</span>
          <HeaderChip label="平均得分" value={avgScore} tone="muted" />
        </div>
      </div>

      {/* ── KPI 4-col ── */}
      <section className="mb-10 grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          eyebrow="总 niches"
          value={totalNiches}
          hint="跨所有扫描的 niche 聚合"
          tone="claude"
        />
        <KpiCard
          eyebrow="高分 niches"
          value={highScoreCount}
          hint="综合得分 ≥ 80"
          tone="success"
          suffix={totalNiches > 0 ? `${Math.round((highScoreCount / totalNiches) * 100)}%` : undefined}
        />
        <KpiCard
          eyebrow="Watchlist"
          value={watchlistCount}
          hint={watchlistAvailable ? '已追踪的 niche 数量' : 'Watchlist 服务待上线'}
          tone="warn"
        />
        <KpiCard
          eyebrow="近 7 天扫描"
          value={scans7d}
          hint="过去 7 天提交的扫描任务"
          tone="neutral"
        />
      </section>

      {/* ── 今日推荐 niches ── */}
      <section className="mb-10">
        <SectionHeader
          title="今日推荐 niches"
          subtitle="按综合得分排序的高潜机会 · 点击查看完整 brief"
        />
        {loading && recommended.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-52 bg-white border border-cream-400 rounded-2xl animate-pulse"
              />
            ))}
          </div>
        ) : recommended.length === 0 ? (
          <EmptyCard
            icon="◎"
            title="还没有推荐 niche"
            sub="提交一次扫描，AI 会自动发现高潜品类"
            ctaLabel="开始第一次扫描 →"
            ctaHref="/opportunity-finder/new"
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {recommended.map((n) => (
              <RecommendedNicheCard key={n.id} niche={n} />
            ))}
          </div>
        )}
      </section>

      {/* ── 2-col split: 最近扫描 ⟷ Watchlist ── */}
      <section className="mb-10 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div>
          <SectionHeader title="最近扫描" subtitle="近 5 条扫描任务" />
          {loading && recentScans.length === 0 ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-16 bg-white border border-cream-400 rounded-xl animate-pulse"
                />
              ))}
            </div>
          ) : recentScans.length === 0 ? (
            <EmptyInline text="还没有扫描记录" />
          ) : (
            <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden divide-y divide-cream-200">
              {recentScans.map((s) => (
                <ScanListRow key={s.id} scan={s} />
              ))}
            </div>
          )}
        </div>

        <div>
          <SectionHeader
            title="Watchlist"
            subtitle="正在追踪的 niche 与得分变化"
            right={
              <Link
                href="/opportunity-finder/watchlist"
                className="text-[11px] text-ink-500 hover:text-claude-orange underline underline-offset-2"
              >
                全部 →
              </Link>
            }
          />
          {!watchlistAvailable ? (
            <EmptyInline text="Watchlist 服务待上线 · 后端即将就绪" />
          ) : loading && recentWatchlist.length === 0 ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-16 bg-white border border-cream-400 rounded-xl animate-pulse"
                />
              ))}
            </div>
          ) : recentWatchlist.length === 0 ? (
            <EmptyInline text="尚未将 niche 加入 Watchlist" />
          ) : (
            <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden divide-y divide-cream-200">
              {recentWatchlist.map((w) => (
                <WatchlistRow key={w.id} item={w} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── 底部大 CTA ── */}
      <section className="mb-6">
        <div className="relative overflow-hidden bg-gradient-to-br from-ink-900 to-ink-800 border border-ink-900 rounded-2xl p-8 sm:p-10 shadow-lift">
          <div
            aria-hidden
            className="absolute -top-12 -right-12 w-56 h-56 rounded-full bg-claude-orange/20 blur-3xl"
          />
          <div className="relative flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
            <div className="max-w-xl">
              <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
                Next step
              </div>
              <h2 className="font-serif text-2xl text-cream-50 tracking-tightish mb-2">
                开启一次新的扫描
              </h2>
              <p className="text-sm text-cream-200 leading-relaxed">
                输入种子词或品类，AI 会自动聚类并对 niche 进行四维评分（需求 · 竞争 · 季节 · 壁垒）
              </p>
            </div>
            <Link
              href="/opportunity-finder/new"
              className="inline-flex items-center justify-center px-6 py-3 bg-claude-orange hover:bg-claude-600 text-white text-sm font-medium rounded-lg shadow-soft transition-colors whitespace-nowrap"
            >
              开始新扫描 →
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function HeaderChip({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'neutral' | 'success' | 'warn' | 'muted';
}) {
  const palette =
    tone === 'success'
      ? 'text-emerald-700'
      : tone === 'warn'
      ? 'text-amber-700'
      : tone === 'muted'
      ? 'text-ink-500'
      : 'text-ink-700';
  return (
    <span
      className={[
        'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border bg-white border-cream-400',
        palette,
      ].join(' ')}
    >
      <span>{label}</span>
      <span className="opacity-60">{value}</span>
    </span>
  );
}

function KpiCard({
  eyebrow,
  value,
  hint,
  tone,
  suffix,
}: {
  eyebrow: string;
  value: number;
  hint: string;
  tone: 'claude' | 'success' | 'warn' | 'neutral';
  suffix?: string;
}) {
  const accent =
    tone === 'success'
      ? 'bg-emerald-500'
      : tone === 'warn'
      ? 'bg-amber-500'
      : tone === 'claude'
      ? 'bg-claude-orange'
      : 'bg-ink-400';
  return (
    <div className="group relative bg-white border border-cream-400 rounded-2xl p-5 hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 transition-all duration-200">
      <div className="flex items-center gap-2 mb-3">
        <span className={`w-1.5 h-1.5 rounded-full ${accent}`} aria-hidden />
        <div className="text-[10px] uppercase tracking-eyebrow font-medium text-ink-500">
          {eyebrow}
        </div>
      </div>
      <div className="flex items-baseline gap-2">
        <div className="font-serif text-3xl text-ink-900 tracking-tightish">{value}</div>
        {suffix && <div className="text-xs text-ink-500">{suffix}</div>}
      </div>
      <div className="mt-2 text-[11px] text-ink-500 leading-relaxed">{hint}</div>
      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </div>
  );
}

function SectionHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-end justify-between mb-4">
      <div>
        <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{title}</h2>
        {subtitle && <p className="text-[11px] text-ink-500 mt-0.5">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

function RecommendedNicheCard({ niche }: { niche: Niche }) {
  const pct = Math.round(niche.scoreOverall * 100);
  const snippet =
    niche.briefSnippet ??
    niche.rationale ??
    '点击查看 AI 生成的客户画像、痛点与差异化机会';
  const tone =
    pct >= 80
      ? 'text-emerald-700 border-emerald-200 bg-emerald-50'
      : pct >= 60
      ? 'text-claude-700 border-claude-200 bg-claude-50'
      : 'text-ink-600 border-cream-400 bg-cream-100';

  return (
    <Link
      href={`/opportunity-finder/niches/${niche.id}`}
      className="group relative bg-white border border-cream-400 rounded-2xl p-5 flex flex-col hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 transition-all duration-200"
    >
      <div className="flex items-start justify-between mb-3 gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-serif text-base text-ink-900 truncate tracking-tightish">
            {niche.label}
          </div>
          <div className="text-[10px] text-ink-500 mt-0.5">
            {Array.isArray(niche.asinIds) ? niche.asinIds.length : 0} ASIN
          </div>
        </div>
        <span
          className={`inline-flex items-center justify-center w-11 h-11 rounded-xl border font-serif text-base shrink-0 ${tone}`}
        >
          {pct}
        </span>
      </div>

      <RadarMini
        demand={niche.scoreDemand}
        competition={niche.scoreCompetition}
        seasonality={niche.scoreSeasonality}
        barrier={niche.scoreBarrier}
      />

      <p className="mt-3 text-[11px] text-ink-500 line-clamp-2 leading-relaxed flex-1">
        {snippet}
      </p>

      <div className="mt-3 flex items-center justify-between text-[11px] text-ink-400 group-hover:text-claude-orange transition-colors">
        <span>查看 brief</span>
        <span aria-hidden>→</span>
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </Link>
  );
}

/** 简易雷达 mini 图：4 维 0..1 → SVG polygon */
function RadarMini({
  demand,
  competition,
  seasonality,
  barrier,
}: {
  demand: number;
  competition: number;
  seasonality: number;
  barrier: number;
}) {
  const size = 96;
  const c = size / 2;
  const r = c - 8;
  const axes = [demand, competition, seasonality, barrier];
  // 4 个轴：上 / 右 / 下 / 左
  const angles = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
  const labels = ['需', '竞', '季', '壁'];
  const points = axes
    .map((v, i) => {
      const radius = Math.max(0, Math.min(1, v)) * r;
      const x = c + radius * Math.cos(angles[i]);
      const y = c + radius * Math.sin(angles[i]);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const ring = (frac: number) =>
    angles
      .map((a) => {
        const x = c + r * frac * Math.cos(a);
        const y = c + r * frac * Math.sin(a);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <div className="flex items-center justify-center bg-cream-50 border border-cream-200 rounded-lg py-3">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        {[0.33, 0.66, 1].map((f) => (
          <polygon
            key={f}
            points={ring(f)}
            fill="none"
            stroke="#E8DDD0"
            strokeWidth={1}
          />
        ))}
        {angles.map((a, i) => (
          <line
            key={i}
            x1={c}
            y1={c}
            x2={c + r * Math.cos(a)}
            y2={c + r * Math.sin(a)}
            stroke="#E8DDD0"
            strokeWidth={1}
          />
        ))}
        <polygon
          points={points}
          fill="rgba(15, 143, 111, 0.25)"
          stroke="#9383BC"
          strokeWidth={1.5}
        />
        {angles.map((a, i) => {
          const lx = c + (r + 4) * Math.cos(a);
          const ly = c + (r + 4) * Math.sin(a);
          return (
            <text
              key={i}
              x={lx}
              y={ly}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="8"
              fill="#7C7066"
            >
              {labels[i]}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

function ScanListRow({ scan }: { scan: Scan }) {
  const subject = scan.seedQuery || scan.category || '(未命名)';
  const duration = useMemo(() => {
    if (!scan.finishedAt) return null;
    const ms = new Date(scan.finishedAt).getTime() - new Date(scan.createdAt).getTime();
    if (ms < 1000) return '<1s';
    if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
    return `${Math.round(ms / 60_000)}m`;
  }, [scan.createdAt, scan.finishedAt]);

  const nicheCount = scan.topNiches?.length ?? 0;

  return (
    <Link
      href={`/opportunity-finder/scans/${scan.id}`}
      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-cream-50 transition-colors group"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 mb-0.5">
          <div className="text-sm font-medium text-ink-800 truncate">{subject}</div>
          <ScanStatusPill status={scan.status} />
        </div>
        <div className="text-[11px] text-ink-500 flex items-center gap-2">
          <span>{scan.marketplace}</span>
          <span className="text-ink-300">·</span>
          <span>{new Date(scan.createdAt).toLocaleString('zh-CN')}</span>
          {duration && (
            <>
              <span className="text-ink-300">·</span>
              <span>耗时 {duration}</span>
            </>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <span className="text-[11px] text-ink-500">
          {nicheCount} <span className="opacity-60">niches</span>
        </span>
        <span
          aria-hidden
          className="text-ink-300 group-hover:text-claude-orange transition-colors"
        >
          →
        </span>
      </div>
    </Link>
  );
}

function ScanStatusPill({ status }: { status: ScanStatus }) {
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
      className={`inline-flex items-center gap-1 px-1.5 py-0 text-[10px] rounded-full border font-medium ${palette}`}
    >
      {status === 'running' && (
        <span className="relative inline-flex w-1 h-1">
          <span className="absolute inline-flex w-full h-full rounded-full bg-claude-orange opacity-75 animate-ping" />
          <span className="relative inline-flex w-1 h-1 rounded-full bg-claude-orange" />
        </span>
      )}
      {label}
    </span>
  );
}

function WatchlistRow({ item }: { item: WatchlistEntry }) {
  const pct = Math.round(item.scoreOverall * 100);
  const prevPct =
    item.scorePrevious != null ? Math.round(item.scorePrevious * 100) : null;
  const delta = prevPct != null ? pct - prevPct : null;

  return (
    <Link
      href={`/opportunity-finder/niches/${item.nicheId}`}
      className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-cream-50 transition-colors group"
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-ink-800 truncate">{item.nicheLabel}</div>
        <div className="text-[11px] text-ink-500 flex items-center gap-2 mt-0.5">
          <span>{item.asinCount} ASIN</span>
          <span className="text-ink-300">·</span>
          <span>加入于 {new Date(item.addedAt).toLocaleDateString('zh-CN')}</span>
        </div>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className="text-right">
          <div className="font-serif text-base text-ink-900 leading-none">{pct}</div>
          {delta != null ? (
            <DeltaPill delta={delta} />
          ) : (
            <div className="text-[10px] text-ink-400 mt-0.5">—</div>
          )}
        </div>
        <span
          aria-hidden
          className="text-ink-300 group-hover:text-claude-orange transition-colors"
        >
          →
        </span>
      </div>
    </Link>
  );
}

function DeltaPill({ delta }: { delta: number }) {
  if (delta === 0) {
    return <div className="text-[10px] text-ink-400 mt-0.5">持平</div>;
  }
  const up = delta > 0;
  const palette = up ? 'text-emerald-700' : 'text-rose-600';
  return (
    <div className={`text-[10px] font-medium mt-0.5 ${palette}`}>
      {up ? '↑' : '↓'} {Math.abs(delta)}
    </div>
  );
}

function EmptyCard({
  icon,
  title,
  sub,
  ctaLabel,
  ctaHref,
}: {
  icon: string;
  title: string;
  sub: string;
  ctaLabel: string;
  ctaHref: string;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
      <div className="text-4xl mb-3" aria-hidden>
        {icon}
      </div>
      <div className="font-serif text-lg text-ink-900 mb-1">{title}</div>
      <div className="text-sm text-ink-500 mb-5">{sub}</div>
      <Link
        href={ctaHref}
        className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
      >
        {ctaLabel}
      </Link>
    </div>
  );
}

function EmptyInline({ text }: { text: string }) {
  return (
    <div className="bg-cream-50 border border-cream-300 border-dashed rounded-2xl p-8 text-center text-xs text-ink-500">
      {text}
    </div>
  );
}
