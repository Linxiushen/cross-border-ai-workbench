'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { request, ApiError } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { NicheCard, type NicheCardData } from '@/components/opportunity-finder/niche-card';

/**
 * Opportunity Finder — Watchlist 页面
 *
 *   /opportunity-finder/watchlist
 *
 * 数据：
 *   GET  /opportunity-finder/watchlist
 *     → { items: WatchedNiche[] }
 *
 *   每个 WatchedNiche 由后端从 watchlist_items.tags 派生而出：
 *   { id, label, asinCount, scores, previousScores?, lastSeenAt, addedAt, tags }
 *
 *   日增 delta = scores.overall - previousScores.overall (后端用最近 2 个 OpportunityNiche 同名实例算)
 *
 *   DELETE /opportunity-finder/watchlist?label=<nicheLabel>
 *     → { removed: number } 把所有带这个 niche 标签的 watchlist_items 删掉
 *
 * 过滤：
 *   - 关键词 (搜 label / tags)
 *   - delta 方向 (上升 / 持平 / 下降)
 */

type WatchedNiche = {
  id: string;            // 取最新一次 niche 记录的 id（用于跳转 compare）
  label: string;
  asinCount: number;
  tags: string[];
  scores: {
    overall: number;
    demand: number;
    competition: number;
    seasonality: number;
    barrier: number;
  };
  previousScores?: {
    overall: number;
  } | null;
  lastSeenAt: string;
  addedAt: string;
};

type DeltaDir = 'all' | 'up' | 'flat' | 'down';

export default function WatchlistPage() {
  return (
    <Suspense fallback={null}>
      <WatchlistInner />
    </Suspense>
  );
}

function WatchlistInner() {
  const [items, setItems] = useState<WatchedNiche[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [dir, setDir] = useState<DeltaDir>('all');
  const [removing, setRemoving] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await request<{ items: WatchedNiche[] }>(
        '/opportunity-finder/watchlist',
      );
      setItems(res.items ?? []);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 404) {
        // 后端尚未部署该路由 → 空态而非报错
        setItems([]);
      } else if (!(e instanceof ApiError && e.status === 401)) {
        toast.error(e?.message ?? '加载 Watchlist 失败');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const remove = useCallback(async (label: string) => {
    if (!confirm(`确认从 Watchlist 移除 "${label}" 的所有 ASIN？`)) return;
    setRemoving((m) => ({ ...m, [label]: true }));
    try {
      const res = await request<{ removed: number }>(
        `/opportunity-finder/watchlist?label=${encodeURIComponent(label)}`,
        { method: 'DELETE' },
      );
      toast.success(`已移除 ${res.removed} 个 ASIN`);
      setItems((arr) => arr.filter((x) => x.label !== label));
    } catch (e: any) {
      toast.error(e?.message ?? '移除失败');
    } finally {
      setRemoving((m) => ({ ...m, [label]: false }));
    }
  }, []);

  // 过滤
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((w) => {
      if (q) {
        const hay = `${w.label} ${(w.tags ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (dir !== 'all') {
        const delta = computeDelta(w);
        if (dir === 'up' && delta <= 0) return false;
        if (dir === 'down' && delta >= 0) return false;
        if (dir === 'flat' && delta !== 0) return false;
      }
      return true;
    });
  }, [items, query, dir]);

  // 统计 (基于未过滤总集)
  const stats = useMemo(() => {
    let up = 0, down = 0, flat = 0;
    for (const w of items) {
      const d = computeDelta(w);
      if (d > 0) up++;
      else if (d < 0) down++;
      else flat++;
    }
    return { up, down, flat, total: items.length };
  }, [items]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Opportunity Finder · Watchlist
        </div>
        <div className="flex items-baseline justify-between gap-4 flex-wrap">
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">
            选品观察清单
          </h1>
          <Link
            href="/opportunity-finder"
            className="text-xs text-ink-500 hover:text-claude-orange"
          >
            ← 返回扫描列表
          </Link>
        </div>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          已收藏的 niche · 每次重跑扫描后自动刷新分数，并显示与上一次的日增 delta
        </p>

        {/* stats chips */}
        <div className="mt-5 flex flex-wrap items-center gap-2 text-[11px]">
          <Chip label="全部" value={stats.total} active={dir === 'all'} onClick={() => setDir('all')} tone="neutral" />
          <span className="text-ink-300">·</span>
          <Chip label="↑ 上升" value={stats.up} active={dir === 'up'} onClick={() => setDir('up')} tone="success" />
          <Chip label="↓ 下降" value={stats.down} active={dir === 'down'} onClick={() => setDir('down')} tone="danger" />
          <Chip label="持平" value={stats.flat} active={dir === 'flat'} onClick={() => setDir('flat')} tone="muted" />
        </div>
      </div>

      {/* search */}
      <div className="mb-6">
        <div className="relative w-full lg:w-80">
          <input
            type="search"
            aria-label="搜索 Niche 名称或标签"
            placeholder="搜索 niche 名 / 标签…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span
            aria-hidden
            className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm"
          >
            ⌕
          </span>
        </div>
      </div>

      {/* list */}
      {loading && items.length === 0 ? (
        <SkeletonGrid />
      ) : visible.length === 0 ? (
        <EmptyState hasQuery={!!query.trim() || dir !== 'all'} onClear={() => { setQuery(''); setDir('all'); }} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {visible.map((w) => (
            <WatchedRow
              key={w.label}
              w={w}
              onRemove={() => remove(w.label)}
              removing={!!removing[w.label]}
            />
          ))}
        </div>
      )}
    </main>
  );
}

/* ──────────────── sub-components ──────────────── */

function WatchedRow({
  w, onRemove, removing,
}: { w: WatchedNiche; onRemove: () => void; removing: boolean }) {
  const card: NicheCardData = {
    id: w.id,
    label: w.label,
    scores: w.scores,
    rationale: w.tags?.length ? `标签: ${w.tags.join(' · ')}` : null,
    asinCount: w.asinCount,
    previousOverall: w.previousScores?.overall ?? null,
  };

  return (
    <div className="relative">
      <NicheCard
        niche={card}
        detailHref={`/opportunity-finder/compare?ids=${encodeURIComponent(w.id)}`}
        compact={false}
      />
      {/* 浮在右上角的删除按钮 (不挤占 NicheCard 内部 hover bar) */}
      <button
        type="button"
        onClick={onRemove}
        disabled={removing}
        className={[
          'absolute top-2 right-2 w-6 h-6 rounded-full',
          'bg-white border border-cream-400 text-ink-400',
          'hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200',
          'flex items-center justify-center text-xs',
          'transition-colors',
          removing ? 'opacity-50 cursor-not-allowed' : '',
        ].join(' ')}
        title="从 Watchlist 移除"
        aria-label="移除"
      >
        {removing ? '…' : '×'}
      </button>

      {/* timestamps footer */}
      <div className="px-5 pb-3 -mt-2 text-[10px] text-ink-400 flex items-center justify-between">
        <span title={new Date(w.addedAt).toLocaleString('zh-CN')}>
          加入于 {fmtRelative(w.addedAt)}
        </span>
        <span title={new Date(w.lastSeenAt).toLocaleString('zh-CN')}>
          最新打分 {fmtRelative(w.lastSeenAt)}
        </span>
      </div>
    </div>
  );
}

function Chip({
  label, value, active, onClick, tone,
}: {
  label: string;
  value: number;
  active: boolean;
  onClick: () => void;
  tone: 'neutral' | 'success' | 'danger' | 'muted';
}) {
  const palette =
    tone === 'success' ? 'text-emerald-700'
    : tone === 'danger' ? 'text-rose-700'
    : tone === 'muted'  ? 'text-ink-500'
    : 'text-ink-700';
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border transition-colors',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : `bg-white border-cream-400 hover:border-ink-300 ${palette}`,
      ].join(' ')}
    >
      <span>{label}</span>
      <span className={active ? 'opacity-80' : 'opacity-60'}>{value}</span>
    </button>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-56 bg-white border border-cream-400 rounded-2xl animate-pulse" />
      ))}
    </div>
  );
}

function EmptyState({ hasQuery, onClear }: { hasQuery: boolean; onClear: () => void }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
      <div className="text-4xl mb-3" aria-hidden>★</div>
      <div className="font-serif text-lg text-ink-900 mb-1">
        {hasQuery ? '没有匹配的 niche' : 'Watchlist 还是空的'}
      </div>
      <div className="text-sm text-ink-500 mb-5">
        {hasQuery
          ? '试试调整搜索词或筛选条件'
          : '在选品发现里点击「加入 Watchlist」即可把高分 niche 长期追踪'}
      </div>
      {hasQuery ? (
        <button
          type="button"
          onClick={onClear}
          className="px-4 py-2 bg-cream-100 hover:bg-cream-200 border border-cream-400 rounded-lg text-sm text-ink-700"
        >
          清除筛选
        </button>
      ) : (
        <Link
          href="/opportunity-finder"
          className="inline-flex items-center px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
        >
          前往选品发现 →
        </Link>
      )}
    </div>
  );
}

/* ──────────────── utils ──────────────── */

function computeDelta(w: WatchedNiche): number {
  const prev = w.previousScores?.overall;
  if (prev == null) return 0;
  return Math.round((w.scores.overall - prev) * 100);
}

function fmtRelative(iso: string): string {
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return '—';
  const diff = Date.now() - d;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo} 月前`;
  return `${Math.floor(mo / 12)} 年前`;
}
