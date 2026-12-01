'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { request, ApiError } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { ScoreRadar } from '@/components/opportunity-finder/score-radar';

/**
 * Niche 详情页 —— /opportunity-finder/niches/[id]?scan=<scanId>
 *
 * 布局:
 *  1. PageHeader 面包屑 + 加入 Watchlist + 对比按钮
 *  2. 4 维 ScoreRadar + 综合分大号显示
 *  3. 左: AI 简报 (画像/痛点/竞品弱点/USP) + 重新生成
 *     右: 趋势图 (近 30 天 score, 无数据则占位)
 *  4. 候选 ASIN 列表 (title / price / BSR / review)
 *  5. 对比 tray: 选中后跳转 /opportunity-finder/compare?ids=...
 *
 * 因为后端只暴露 GET /scans/:id 而非 /niches/:id，我们用 ?scan=<scanId>
 * 查询参数定位 niche；若缺失则在最近 30 条扫描里反查。
 */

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
  createdAt?: string;
};

type Scan = {
  id: string;
  seedQuery: string | null;
  category: string | null;
  marketplace: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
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
  takenAt: string;
};

type Brief = {
  id: string;
  nicheId: string;
  avatar: { age: string; gender: string; lifestyle: string; painPoints: string[] };
  painPoints: string[];
  competitorWeaknesses: string[];
  recommendedUSPs: string[];
  generatedAt?: string;
};

type ScanDetail = {
  scan: Scan;
  niches: Niche[];
  snapshotCount: number;
};

const COMPARE_KEY = 'neptune.of.compareTray';

export default function NicheDetailPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NicheDetailInner />
    </Suspense>
  );
}

function NicheDetailInner() {
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const nicheId = params?.id;
  const scanHint = search?.get('scan') ?? null;

  const [niche, setNiche] = useState<Niche | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [siblingNiches, setSiblingNiches] = useState<Niche[]>([]);
  const [loadingNiche, setLoadingNiche] = useState(true);
  const [notFound, setNotFound] = useState(false);

  // load niche by resolving via scan detail
  const resolveNiche = useCallback(async () => {
    if (!nicheId) return;
    setLoadingNiche(true);
    setNotFound(false);
    try {
      const tryScan = async (scanId: string): Promise<boolean> => {
        try {
          const detail = await request<ScanDetail>(`/opportunity-finder/scans/${scanId}`);
          const hit = detail.niches.find((n) => n.id === nicheId);
          if (hit) {
            setNiche(hit);
            setScan(detail.scan);
            setSiblingNiches(detail.niches);
            return true;
          }
          return false;
        } catch {
          return false;
        }
      };

      if (scanHint) {
        const ok = await tryScan(scanHint);
        if (ok) return;
      }
      // fallback: walk recent scans looking for the niche
      const list = await request<{ items: Array<Scan & { topNiches?: Niche[] }> }>(
        '/opportunity-finder/scans?limit=30',
      );
      for (const s of list.items ?? []) {
        if ((s.topNiches ?? []).some((n) => n.id === nicheId)) {
          const ok = await tryScan(s.id);
          if (ok) return;
        }
      }
      // exhaustive: try every scan id (slow but bounded by limit=30)
      for (const s of list.items ?? []) {
        const ok = await tryScan(s.id);
        if (ok) return;
      }
      setNotFound(true);
    } catch (e: any) {
      if (!(e instanceof ApiError && e.status === 401)) {
        toast.error('加载 niche 详情失败');
      }
      setNotFound(true);
    } finally {
      setLoadingNiche(false);
    }
  }, [nicheId, scanHint]);

  useEffect(() => { resolveNiche(); }, [resolveNiche]);

  if (loadingNiche && !niche) return <PageSkeleton />;

  if (notFound || !niche || !scan) {
    return (
      <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
        <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
          <div className="text-4xl mb-3" aria-hidden>?</div>
          <div className="font-serif text-lg text-ink-900 mb-1">没找到这个 niche</div>
          <div className="text-sm text-ink-500 mb-5">
            链接可能已过期, 或对应扫描已被清理。
          </div>
          <Link
            href="/opportunity-finder"
            className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
          >
            返回选品机会发现
          </Link>
        </div>
      </main>
    );
  }

  return (
    <NicheDetailReady
      niche={niche}
      scan={scan}
      siblingNiches={siblingNiches}
      onReloadNiche={resolveNiche}
      router={router}
    />
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Ready: niche/scan known                                       */
/* ────────────────────────────────────────────────────────────── */

function NicheDetailReady({
  niche, scan, siblingNiches, onReloadNiche, router,
}: {
  niche: Niche;
  scan: Scan;
  siblingNiches: Niche[];
  onReloadNiche: () => void;
  router: ReturnType<typeof useRouter>;
}) {
  const pct = Math.round((niche.scoreOverall ?? 0) * 100);
  const pctOf = (v: number | null | undefined) =>
    Math.round(Math.max(0, Math.min(1, v ?? 0)) * 100);
  const subject = scan.seedQuery || scan.category || '未命名扫描';

  // compare tray (persist in localStorage so navigation preserves selection)
  const [tray, setTray] = useState<string[]>(() => readTray());
  useEffect(() => { writeTray(tray); }, [tray]);

  const inTray = tray.includes(niche.id);
  const toggleTray = () => {
    setTray((prev) =>
      prev.includes(niche.id)
        ? prev.filter((x) => x !== niche.id)
        : prev.length >= 3
          ? (toast.info('最多对比 3 个 niche'), prev)
          : [...prev, niche.id],
    );
  };
  const goCompare = () => {
    if (tray.length < 2) {
      toast.info('请至少选 2 个 niche 进行对比');
      return;
    }
    router.push(`/opportunity-finder/compare?ids=${tray.join(',')}`);
  };

  // add to watchlist
  const [adding, setAdding] = useState(false);
  const addWatch = async () => {
    setAdding(true);
    try {
      const res = await request<{ itemsCreated: number }>(
        `/opportunity-finder/niches/${niche.id}/watch`,
        { method: 'POST', body: JSON.stringify({ topN: 10 }) },
      );
      if (res.itemsCreated > 0) {
        toast.success(`已添加 ${res.itemsCreated} 个 ASIN 至 Watchlist`);
      } else {
        toast.info('这些 ASIN 已在 Watchlist 中');
      }
    } catch (e: any) {
      toast.error(e?.message ?? '加入 Watchlist 失败');
    } finally {
      setAdding(false);
    }
  };

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto pb-32">
      {/* ── breadcrumbs ── */}
      <nav className="text-xs text-ink-500 mb-3 flex items-center gap-1.5">
        <Link href="/opportunity-finder" className="hover:text-claude-orange">
          Opportunity Finder
        </Link>
        <span className="text-ink-300">/</span>
        <Link
          href={`/opportunity-finder?scan=${scan.id}`}
          className="hover:text-claude-orange truncate max-w-[160px]"
          title={`Scan #${scan.id.slice(0, 8)} — ${subject}`}
        >
          扫描 #{scan.id.slice(0, 8)}
        </Link>
        <span className="text-ink-300">/</span>
        <span className="text-ink-700 truncate" title={niche.label}>{niche.label}</span>
      </nav>

      {/* ── header ── */}
      <header className="mb-8 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Niche · {scan.marketplace}
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish truncate font-semibold">{niche.label}</h1>
          {niche.rationale && (
            <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">
              {niche.rationale}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-ink-500">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-cream-400 bg-white">
              <span className="w-1.5 h-1.5 rounded-full bg-claude-orange" />
              {Array.isArray(niche.asinIds) ? niche.asinIds.length : 0} ASIN
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-cream-400 bg-white">
              {subject}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-cream-400 bg-white">
              {new Date(scan.createdAt).toLocaleString('zh-CN')}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTray}
            className={[
              'inline-flex items-center gap-1.5 px-3.5 py-2 text-sm rounded-lg border font-medium transition-colors',
              inTray
                ? 'bg-ink-900 text-cream-50 border-ink-900'
                : 'bg-white text-ink-700 border-cream-400 hover:border-ink-300',
            ].join(' ')}
          >
            {inTray ? '已加入对比' : '加入对比'}
            <span className="text-[11px] opacity-70">({tray.length}/3)</span>
          </button>
          <button
            type="button"
            onClick={addWatch}
            disabled={adding}
            className="inline-flex items-center px-4 py-2 bg-claude-orange hover:bg-claude-600 text-white text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {adding ? '加入中…' : '加入 Watchlist →'}
          </button>
        </div>
      </header>

      {/* ── radar + big score ── */}
      <section className="mb-8 bg-white border border-cream-400 rounded-2xl p-6 shadow-soft">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-6 items-center">
          <ScoreRadar
            size={240}
            dimensions={[
              { key: 'demand', label: '需求', value: pctOf(niche.scoreDemand) },
              { key: 'competition', label: '竞争', value: pctOf(niche.scoreCompetition) },
              { key: 'seasonality', label: '季节', value: pctOf(niche.scoreSeasonality) },
              { key: 'barrier', label: '壁垒', value: pctOf(niche.scoreBarrier) },
            ]}
            color="#9383BC"
          />
          <div className="flex flex-col items-center justify-center bg-cream-50 border border-cream-200 rounded-2xl px-8 py-6 min-w-[180px]">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">综合评分</div>
            <div className="font-serif text-6xl text-ink-900 leading-none">{pct}</div>
            <div className="text-[11px] text-ink-500 mt-2 uppercase tracking-wider">/ 100</div>
            <div className="mt-3 text-xs text-ink-600 text-center">
              {pct >= 75 ? '强烈推荐' : pct >= 50 ? '值得跟进' : '需谨慎评估'}
            </div>
          </div>
        </div>
      </section>

      {/* ── split: brief + trend ── */}
      <section className="mb-8 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Suspense fallback={<PaneSkeleton label="AI 简报" />}>
          <BriefPane nicheId={niche.id} />
        </Suspense>
        <Suspense fallback={<PaneSkeleton label="趋势图" />}>
          <TrendPane nicheId={niche.id} />
        </Suspense>
      </section>

      {/* ── ASIN list ── */}
      <section className="mb-8">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="font-serif text-lg text-ink-900 tracking-tightish">候选 ASIN</h2>
          <span className="text-[11px] text-ink-400">
            来自 niche 的 top 商品快照
          </span>
        </div>
        <Suspense fallback={<AsinListSkeleton />}>
          <AsinList scanId={scan.id} label={niche.label} asinIds={niche.asinIds} />
        </Suspense>
      </section>

      {/* ── compare tray docked ── */}
      <CompareTray
        tray={tray}
        siblings={siblingNiches}
        onClear={() => setTray([])}
        onRemove={(id) => setTray((p) => p.filter((x) => x !== id))}
        onGo={goCompare}
      />
    </main>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Brief pane                                                    */
/* ────────────────────────────────────────────────────────────── */

function BriefPane({ nicheId }: { nicheId: string }) {
  const [brief, setBrief] = useState<Brief | null>(null);
  const [loading, setLoading] = useState(false);
  const [generated, setGenerated] = useState(false);

  const regenerate = useCallback(async () => {
    setLoading(true);
    try {
      const res = await request<{ brief: Brief }>(
        `/opportunity-finder/niches/${nicheId}/brief`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setBrief(res.brief);
      setGenerated(true);
      toast.success('简报已重新生成');
    } catch (e: any) {
      toast.error(e?.message ?? '生成简报失败');
    } finally {
      setLoading(false);
    }
  }, [nicheId]);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-serif text-lg text-ink-900 tracking-tightish">AI 简报</h3>
        <button
          type="button"
          onClick={regenerate}
          disabled={loading}
          className="text-xs text-ink-500 hover:text-claude-orange disabled:opacity-50"
        >
          {loading ? '生成中…' : brief ? '↻ 重新生成' : '生成简报'}
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex flex-col items-center justify-center py-10 text-sm text-ink-500 gap-3">
          <span className="w-6 h-6 border-2 border-claude-orange border-t-transparent rounded-full animate-spin" />
          <span>AI 正在分析这个 niche…</span>
        </div>
      ) : !brief ? (
        <div className="flex-1 flex flex-col items-center justify-center py-10 text-center">
          <div className="text-3xl mb-3" aria-hidden>✎</div>
          <div className="text-sm text-ink-700 mb-1">还没生成产品开发 brief</div>
          <div className="text-xs text-ink-500 mb-4">点击右上角"生成简报"启动 AI 分析</div>
          <button
            type="button"
            onClick={regenerate}
            className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium"
          >
            生成简报
          </button>
        </div>
      ) : (
        <div className="space-y-4 flex-1">
          <BriefBlock title="客户画像">
            <div className="text-xs text-ink-700 space-y-1">
              <div><span className="text-ink-500">年龄:</span> {brief.avatar?.age || '—'}</div>
              <div><span className="text-ink-500">性别:</span> {brief.avatar?.gender || '—'}</div>
              <div><span className="text-ink-500">生活方式:</span> {brief.avatar?.lifestyle || '—'}</div>
            </div>
            {brief.avatar?.painPoints?.length > 0 && (
              <ul className="mt-2 list-disc list-inside text-xs text-ink-700 space-y-0.5">
                {brief.avatar.painPoints.map((p, i) => (<li key={i}>{p}</li>))}
              </ul>
            )}
          </BriefBlock>
          <BriefBlock title="痛点清单">
            <BulletList items={brief.painPoints} />
          </BriefBlock>
          <BriefBlock title="竞品弱点">
            <BulletList items={brief.competitorWeaknesses} />
          </BriefBlock>
          <BriefBlock title="推荐 USP">
            <BulletList items={brief.recommendedUSPs} />
          </BriefBlock>
          {generated && (
            <div className="text-[10px] text-ink-400 italic">
              ※ 内容由 AI 生成, 仅供参考
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BriefBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-cream-50 border border-cream-200 rounded-xl p-4">
      <div className="text-[11px] uppercase tracking-eyebrow text-claude-orange mb-2 font-medium">{title}</div>
      {children}
    </div>
  );
}

function BulletList({ items }: { items?: string[] }) {
  if (!items || items.length === 0) {
    return <div className="text-xs text-ink-400">—</div>;
  }
  return (
    <ul className="list-disc list-inside text-xs text-ink-700 space-y-0.5">
      {items.map((s, i) => (<li key={i}>{s}</li>))}
    </ul>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Trend pane                                                    */
/* ────────────────────────────────────────────────────────────── */

function TrendPane({ nicheId }: { nicheId: string }) {
  // Backend 没有提供 niche 历史 score 端点; 这里展示占位 + 文档化未来集成路径。
  // 当 /niches/:id/snapshots 上线后, 替换 placeholder 即可。
  const [hasData] = useState(false);

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft flex flex-col">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-serif text-lg text-ink-900 tracking-tightish">近 30 天趋势</h3>
        <span className="text-[11px] text-ink-400">综合评分变化</span>
      </div>

      {!hasData ? (
        <TrendPlaceholder />
      ) : (
        <TrendChart nicheId={nicheId} />
      )}

      <div className="mt-4 pt-4 border-t border-cream-200 grid grid-cols-3 gap-3 text-center">
        <TrendStat label="最近" value="—" tone="neutral" />
        <TrendStat label="7 天变化" value="—" tone="neutral" />
        <TrendStat label="30 天峰值" value="—" tone="neutral" />
      </div>
    </div>
  );
}

function TrendPlaceholder() {
  // Simple SVG sparkline placeholder
  const points = [62, 58, 64, 70, 66, 72, 75, 78, 74, 80, 82, 79];
  const w = 320, h = 120;
  const max = 100;
  const stepX = w / (points.length - 1);
  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${i * stepX},${h - (p / max) * h}`)
    .join(' ');
  return (
    <div className="flex-1 flex flex-col items-center justify-center">
      <div className="relative w-full max-w-[360px]">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-32 text-cream-300">
          <defs>
            <linearGradient id="trendFill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.18" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${path} L ${w},${h} L 0,${h} Z`} fill="url(#trendFill)" />
          <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="4 4" />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="bg-white/80 backdrop-blur px-3 py-1.5 rounded-full text-[11px] text-ink-500 border border-cream-300">
            暂无历史数据
          </div>
        </div>
      </div>
      <div className="mt-4 text-xs text-ink-500 text-center max-w-xs leading-relaxed">
        每次扫描或重跑都会留下一个数据点 · 累计 ≥2 个点后会自动出曲线
      </div>
    </div>
  );
}

function TrendChart({ nicheId }: { nicheId: string }) {
  // Reserved for future use when /niches/:nicheId/snapshots ships.
  void nicheId;
  return null;
}

function TrendStat({
  label, value, tone,
}: { label: string; value: string; tone: 'up' | 'down' | 'neutral' }) {
  const color =
    tone === 'up' ? 'text-emerald-700' :
    tone === 'down' ? 'text-rose-700' :
    'text-ink-700';
  return (
    <div>
      <div className="text-[10px] text-ink-500 uppercase tracking-wider mb-0.5">{label}</div>
      <div className={`text-sm font-medium ${color}`}>{value}</div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  ASIN list                                                     */
/* ────────────────────────────────────────────────────────────── */

function AsinList({
  scanId, label, asinIds,
}: { scanId: string; label: string; asinIds: string[] }) {
  const [items, setItems] = useState<AsinSnapshot[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(false);
      try {
        const params = new URLSearchParams();
        params.set('scanId', scanId);
        if (label) params.set('niche', label);
        params.set('limit', '20');
        const res = await request<{ items: AsinSnapshot[] }>(
          `/opportunity-finder/asin-snapshots?${params.toString()}`,
        );
        if (cancelled) return;
        // Prefer items whose asin is in asinIds, then fill the rest
        const pin = new Set(asinIds ?? []);
        const sorted = [...(res.items ?? [])].sort((a, b) => {
          const aIn = pin.has(a.asin) ? 0 : 1;
          const bIn = pin.has(b.asin) ? 0 : 1;
          if (aIn !== bIn) return aIn - bIn;
          return (b.estimatedRevenueCents ?? 0) - (a.estimatedRevenueCents ?? 0);
        });
        setItems(sorted);
      } catch (e: any) {
        if (cancelled) return;
        if (!(e instanceof ApiError && e.status === 401)) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [scanId, label, asinIds]);

  if (loading) return <AsinListSkeleton />;

  if (error) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center text-sm text-rose-700">
        加载 ASIN 列表失败
      </div>
    );
  }

  if (!items || items.length === 0) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-10 text-center">
        <div className="text-3xl mb-2" aria-hidden>◌</div>
        <div className="text-sm text-ink-700 mb-1">这个 niche 暂无 ASIN 快照</div>
        <div className="text-xs text-ink-500">重跑扫描可重新生成候选商品</div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {items.map((it) => (
        <AsinCard key={it.id} item={it} highlighted={(asinIds ?? []).includes(it.asin)} />
      ))}
    </div>
  );
}

function AsinCard({ item, highlighted }: { item: AsinSnapshot; highlighted: boolean }) {
  const price = item.priceCents != null ? `$${(item.priceCents / 100).toFixed(2)}` : '—';
  const revenue = item.estimatedRevenueCents != null
    ? `$${Math.round(item.estimatedRevenueCents / 100).toLocaleString()}`
    : '—';
  return (
    <div className={[
      'bg-white border rounded-2xl p-4 flex flex-col gap-3 hover:shadow-lift transition-all',
      highlighted ? 'border-claude-300 ring-1 ring-claude-200' : 'border-cream-400 hover:border-ink-200',
    ].join(' ')}>
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 rounded-lg bg-cream-100 border border-cream-300 flex items-center justify-center font-mono text-[10px] text-ink-500 shrink-0">
          {item.asin.slice(0, 4)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-ink-800 line-clamp-2 leading-snug">
            {item.title || '(无标题)'}
          </div>
          <div className="mt-1 text-[10px] text-ink-500 font-mono">{item.asin}</div>
        </div>
        {highlighted && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-claude-50 text-claude-700 border border-claude-200 shrink-0">
            niche top
          </span>
        )}
      </div>

      <div className="grid grid-cols-4 gap-2 pt-3 border-t border-cream-200">
        <Stat label="售价" value={price} />
        <Stat label="BSR" value={item.bsr != null ? `#${item.bsr.toLocaleString()}` : '—'} />
        <Stat label="评论" value={item.reviewCount != null ? item.reviewCount.toLocaleString() : '—'} />
        <Stat label="月营收" value={revenue} />
      </div>

      {item.rating != null && (
        <div className="flex items-center gap-1 text-[11px] text-ink-600">
          <span className="text-claude-orange">★</span>
          <span>{item.rating.toFixed(1)}</span>
          <span className="text-ink-400">/ 5</span>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] text-ink-500 uppercase tracking-wider mb-0.5">{label}</div>
      <div className="text-xs font-medium text-ink-800 truncate" title={value}>{value}</div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Compare tray                                                  */
/* ────────────────────────────────────────────────────────────── */

function CompareTray({
  tray, siblings, onClear, onRemove, onGo,
}: {
  tray: string[];
  siblings: Niche[];
  onClear: () => void;
  onRemove: (id: string) => void;
  onGo: () => void;
}) {
  if (tray.length === 0) return null;
  const byId = new Map(siblings.map((n) => [n.id, n]));
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-3xl w-[calc(100%-2rem)] animate-fade-up">
      <div className="bg-ink-900 text-cream-50 rounded-2xl shadow-lift border border-ink-800 px-5 py-3 flex items-center gap-4">
        <div className="text-[11px] uppercase tracking-eyebrow opacity-70">
          对比 {tray.length}/3
        </div>
        <div className="flex-1 flex items-center gap-2 overflow-x-auto">
          {tray.map((id) => {
            const n = byId.get(id);
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 px-2 py-1 bg-ink-800 text-xs rounded-full border border-ink-700"
              >
                <span className="max-w-[120px] truncate">{n?.label ?? id.slice(0, 8)}</span>
                <button
                  type="button"
                  onClick={() => onRemove(id)}
                  className="opacity-60 hover:opacity-100"
                  aria-label="移除"
                >×</button>
              </span>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onClear}
          className="text-xs opacity-70 hover:opacity-100"
        >
          清空
        </button>
        <button
          type="button"
          onClick={onGo}
          className="inline-flex items-center px-3.5 py-1.5 bg-claude-orange hover:bg-claude-600 text-white text-xs rounded-lg font-medium"
        >
          对比 →
        </button>
      </div>
    </div>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Skeletons                                                     */
/* ────────────────────────────────────────────────────────────── */

function PageSkeleton() {
  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <div className="h-3 w-64 bg-cream-200 rounded mb-4 animate-pulse" />
      <div className="h-8 w-96 bg-cream-200 rounded mb-3 animate-pulse" />
      <div className="h-4 w-80 bg-cream-200 rounded mb-8 animate-pulse" />
      <div className="h-48 bg-white border border-cream-400 rounded-2xl mb-8 animate-pulse" />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
        <div className="h-80 bg-white border border-cream-400 rounded-2xl animate-pulse" />
        <div className="h-80 bg-white border border-cream-400 rounded-2xl animate-pulse" />
      </div>
      <AsinListSkeleton />
    </main>
  );
}

function PaneSkeleton({ label }: { label: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-6 shadow-soft">
      <div className="flex items-center justify-between mb-4">
        <div className="font-serif text-lg text-ink-900 tracking-tightish">{label}</div>
        <div className="h-3 w-12 bg-cream-200 rounded animate-pulse" />
      </div>
      <div className="h-48 bg-cream-100 rounded-xl animate-pulse" />
    </div>
  );
}

function AsinListSkeleton() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-36 bg-white border border-cream-400 rounded-2xl animate-pulse" />
      ))}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────── */
/*  Compare tray persistence                                      */
/* ────────────────────────────────────────────────────────────── */

function readTray(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(COMPARE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string').slice(0, 3) : [];
  } catch {
    return [];
  }
}

function writeTray(ids: string[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COMPARE_KEY, JSON.stringify(ids));
  } catch {
    /* quota — ignore */
  }
}
