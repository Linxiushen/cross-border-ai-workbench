'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { request } from '@/lib/api';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { toast } from '@/components/ui/toast';

/**
 * Universal search page —— mirrors `GET /v1/search` from the API.
 *
 * URL contract:
 *   /search?q=...&types=draft,scan,...
 *
 * The page state is the URL — typing into the input debounces and pushes a
 * new query string, so deep links and back/forward navigation are honoured.
 * Filter chips toggle which types are included.
 *
 * Polish:
 *   - Recent searches persisted in localStorage (top 5) shown when input empty.
 *   - Lightweight client-side re-ranking: title-prefix > title-substring > body.
 *   - Matched substring is highlighted inside titles/subtitles.
 *   - Keyboard navigation: ↑/↓ move, Enter opens, Esc clears query or blurs,
 *     "/" anywhere on the page focuses the input.
 *   - "Open all" link per group jumps to a single-type filtered view.
 */

type SearchType = 'draft' | 'scan' | 'conversation' | 'keyword' | 'asin';
const ALL_TYPES: SearchType[] = ['draft', 'scan', 'conversation', 'keyword', 'asin'];

type SearchItem = {
  id: string;
  title: string;
  subtitle: string | null;
  badge: string | null;
  href: string;
  timestamp: string;
  score: number;
};

type SearchGroup = {
  type: SearchType;
  total: number;
  items: SearchItem[];
};

type UniversalResponse = {
  q: string;
  types: SearchType[];
  took_ms: number;
  groups: SearchGroup[];
};

const TYPE_LABELS: Record<SearchType, { en: string; zh: string; icon: string }> = {
  draft:        { en: 'Drafts',        zh: '草稿',     icon: '✎' },
  scan:         { en: 'Scans',         zh: '机会扫描', icon: '◎' },
  conversation: { en: 'Conversations', zh: '对话',     icon: '✦' },
  keyword:      { en: 'Keywords',      zh: '关键词',   icon: '⌕' },
  asin:         { en: 'ASINs',         zh: 'ASIN',     icon: '⌗' },
};

const RECENT_KEY = 'neptune:search:recent';
const RECENT_MAX = 5;

export default function SearchPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SearchPageInner />
    </Suspense>
  );
}

function SearchPageInner() {
  const router = useRouter();
  const params = useSearchParams();
  const urlQ = params.get('q') ?? '';
  const urlTypes = params.get('types');

  const [q, setQ] = useState(urlQ);
  const [activeTypes, setActiveTypes] = useState<Set<SearchType>>(() => parseTypes(urlTypes));
  const [data, setData] = useState<UniversalResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchRequests = useRef(createLatestRequestGuard());

  // Hydrate recent searches from localStorage once on mount.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(RECENT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setRecent(parsed.filter((s): s is string => typeof s === 'string').slice(0, RECENT_MAX));
        }
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Persist a successful query to recent history (debounced via fetch completion).
  const pushRecent = useCallback((needle: string) => {
    const trimmed = needle.trim();
    if (!trimmed) return;
    setRecent((prev) => {
      const next = [trimmed, ...prev.filter((s) => s.toLowerCase() !== trimmed.toLowerCase())].slice(0, RECENT_MAX);
      try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const clearRecent = useCallback(() => {
    setRecent([]);
    try {
      window.localStorage.removeItem(RECENT_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  // Sync URL → input when user navigates back/forward.
  useEffect(() => {
    setQ(urlQ);
    setActiveTypes(parseTypes(urlTypes));
  }, [urlQ, urlTypes]);

  // Push URL whenever q or types changes, debounced.
  useEffect(() => {
    const handle = setTimeout(() => {
      const sp = new URLSearchParams();
      if (q.trim()) sp.set('q', q.trim());
      const t = [...activeTypes];
      if (t.length && t.length !== ALL_TYPES.length) sp.set('types', t.join(','));
      const next = sp.toString();
      router.replace(next ? `/search?${next}` : '/search', { scroll: false });
    }, 250);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, [...activeTypes].sort().join(',')]);

  // Fire backend query when the (committed) URL changes.
  const fetchSearch = useCallback(
    async (needle: string, types: Set<SearchType>) => {
      if (!needle.trim()) {
        searchRequests.current.cancel();
        setData(null);
        setLoading(false);
        return;
      }
      const ticket = searchRequests.current.begin();
      setData(null);
      setLoading(true);
      try {
        const sp = new URLSearchParams();
        sp.set('q', needle.trim());
        sp.set('limit', '15');
        if (types.size && types.size !== ALL_TYPES.length) {
          sp.set('types', [...types].join(','));
        }
        const body = await request<UniversalResponse>(`/search?${sp.toString()}`, { signal: ticket.signal });
        if (!searchRequests.current.isCurrent(ticket)) return;
        setData(body);
        // Only remember queries that returned anything — avoid polluting history.
        const hits = body.groups.reduce((acc, g) => acc + g.total, 0);
        if (hits > 0) pushRecent(needle);
      } catch (error) {
        if (searchRequests.current.isCurrent(ticket) && !isAbortError(error)) {
          toast.error(`搜索失败: ${error instanceof Error ? error.message : String(error)}`);
        }
      } finally {
        if (searchRequests.current.isCurrent(ticket)) setLoading(false);
        searchRequests.current.finish(ticket);
      }
    },
    [pushRecent],
  );

  // Debounce fetch alongside URL push.
  useEffect(() => {
    const handle = setTimeout(() => {
      void fetchSearch(q, activeTypes);
    }, 280);
    return () => {
      clearTimeout(handle);
      searchRequests.current.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, [...activeTypes].sort().join(',')]);

  const totalHits = useMemo(
    () => (data?.groups ?? []).reduce((acc, g) => acc + g.total, 0),
    [data],
  );

  // Client-side re-rank: title-prefix > title-substring > everything else.
  // Keeps server's recency sort as the final tiebreaker.
  const rankedGroups = useMemo<SearchGroup[]>(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    if (!needle) return data.groups;
    return data.groups.map((g) => ({
      ...g,
      items: [...g.items]
        .map((it, i) => ({ it, i, boost: fuzzyBoost(it, needle) }))
        .sort((a, b) => (b.boost - a.boost) || (a.i - b.i))
        .map(({ it }) => it),
    }));
  }, [data, q]);

  const visibleGroups = useMemo(() => {
    if (activeTypes.size === 0 || activeTypes.size === ALL_TYPES.length) return rankedGroups;
    return rankedGroups.filter((g) => activeTypes.has(g.type));
  }, [rankedGroups, activeTypes]);

  // Flattened item list for keyboard navigation.
  const flatItems = useMemo(() => {
    const out: Array<{ groupType: SearchType; item: SearchItem }> = [];
    for (const g of visibleGroups) {
      for (const it of g.items) out.push({ groupType: g.type, item: it });
    }
    return out;
  }, [visibleGroups]);

  useEffect(() => {
    if (cursor >= flatItems.length) setCursor(0);
  }, [flatItems.length, cursor]);

  const toggleType = (t: SearchType) => {
    setActiveTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      if (next.size === 0) return new Set(ALL_TYPES);
      return next;
    });
  };

  // Global "/" focuses the input; Esc clears the query when focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const editable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        (target?.isContentEditable ?? false);
      if (e.key === '/' && !editable) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(Math.max(flatItems.length - 1, 0), c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter') {
      const target = flatItems[cursor];
      if (target) {
        e.preventDefault();
        router.push(target.item.href);
      }
    } else if (e.key === 'Escape') {
      if (q) {
        e.preventDefault();
        setQ('');
      } else {
        inputRef.current?.blur();
      }
    }
  };

  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Universal Search
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">全局搜索</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          跨草稿 / 机会扫描 / 对话 / 关键词 / ASIN 的统一检索。结果按更新时间排序,标题匹配优先。
        </p>
      </div>

      {/* Search input */}
      <div className="bg-white border border-cream-400 rounded-2xl p-4 shadow-soft mb-5">
        <label className="flex items-center gap-3">
          <span className="text-ink-400 text-base shrink-0" aria-hidden>⌕</span>
          <input
            ref={inputRef}
            autoFocus
            type="search"
            value={q}
            onChange={(e) => { setQ(e.target.value); setCursor(0); }}
            onKeyDown={onInputKey}
            placeholder="输入关键词、ASIN、品牌、对话标题... (按 / 聚焦)"
            className="flex-1 bg-transparent outline-none text-sm text-ink-900 placeholder:text-ink-400"
          />
          {loading && (
            <span className="text-[10px] text-ink-400 shrink-0 font-mono">搜索中...</span>
          )}
          {!loading && data && (
            <span className="text-[10px] text-ink-400 shrink-0 font-mono">
              {totalHits} 条 · {data.took_ms}ms
            </span>
          )}
          <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono bg-cream-100 border border-cream-400 rounded text-ink-500 shrink-0">
            /
          </kbd>
        </label>
      </div>

      {/* Filter chips */}
      <div className="flex flex-wrap items-center gap-2 mb-6">
        <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 mr-1">
          Filter
        </span>
        {ALL_TYPES.map((t) => {
          const active = activeTypes.has(t);
          const count = data?.groups.find((g) => g.type === t)?.total ?? 0;
          return (
            <button
              key={t}
              type="button"
              onClick={() => toggleType(t)}
              className={[
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-medium transition-colors',
                active
                  ? 'bg-claude-orange text-white border-claude-orange'
                  : 'bg-white text-ink-700 border-cream-400 hover:border-claude-300 hover:text-claude-orange',
              ].join(' ')}
              aria-pressed={active}
            >
              <span aria-hidden>{TYPE_LABELS[t].icon}</span>
              <span>{TYPE_LABELS[t].zh}</span>
              {data && (
                <span
                  className={[
                    'ml-1 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] tabular-nums font-mono',
                    active ? 'bg-white/20 text-white' : 'bg-cream-100 text-ink-500',
                  ].join(' ')}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setActiveTypes(new Set(ALL_TYPES))}
          className="ml-2 text-[11px] text-ink-500 hover:text-claude-orange underline-offset-2 hover:underline"
        >
          重置
        </button>
      </div>

      {/* Results */}
      {q.trim() === '' ? (
        <RecentShell
          recent={recent}
          onPick={(s) => { setQ(s); inputRef.current?.focus(); }}
          onClear={clearRecent}
        />
      ) : loading && !data ? (
        <ResultsSkeleton />
      ) : visibleGroups.length === 0 || totalHits === 0 ? (
        <NoResultsShell
          query={q.trim()}
          hasActiveTypeFilter={activeTypes.size > 0 && activeTypes.size !== ALL_TYPES.length}
          onResetTypes={() => setActiveTypes(new Set(ALL_TYPES))}
          onShorten={() => setQ(q.trim().slice(0, Math.max(2, Math.floor(q.trim().length / 2))))}
        />
      ) : (
        <div className="space-y-6">
          {visibleGroups.map((g) => {
            // Compute the per-row cursor offset so the highlighted row matches
            // the flat keyboard cursor.
            let offset = 0;
            for (const vg of visibleGroups) {
              if (vg.type === g.type) break;
              offset += vg.items.length;
            }
            return (
              <GroupCard
                key={g.type}
                group={g}
                needle={q.trim()}
                cursor={cursor}
                cursorOffset={offset}
                onlyThisType={activeTypes.size === 1 && activeTypes.has(g.type)}
                onOpenAll={() => setActiveTypes(new Set([g.type]))}
              />
            );
          })}
        </div>
      )}
    </main>
  );
}

function GroupCard({
  group,
  needle,
  cursor,
  cursorOffset,
  onlyThisType,
  onOpenAll,
}: {
  group: SearchGroup;
  needle: string;
  cursor: number;
  cursorOffset: number;
  onlyThisType: boolean;
  onOpenAll: () => void;
}) {
  if (group.total === 0) {
    return (
      <section className="bg-white border border-cream-300 rounded-2xl p-5 opacity-60">
        <header className="flex items-center justify-between mb-1">
          <h2 className="font-serif text-base text-ink-900 tracking-tightish">
            <span className="mr-2" aria-hidden>{TYPE_LABELS[group.type].icon}</span>
            {TYPE_LABELS[group.type].zh}
          </h2>
          <span className="text-[10px] uppercase tracking-eyebrow text-ink-400">0 hits</span>
        </header>
        <p className="text-xs text-ink-400">该类型下没有匹配结果。</p>
      </section>
    );
  }
  const showOpenAll = !onlyThisType && group.total >= group.items.length;
  return (
    <section className="bg-white border border-cream-400 rounded-2xl overflow-hidden shadow-soft">
      <header className="px-5 py-3 border-b border-cream-200 flex items-center justify-between bg-cream-50/50">
        <h2 className="font-serif text-base text-ink-900 tracking-tightish">
          <span className="mr-2" aria-hidden>{TYPE_LABELS[group.type].icon}</span>
          {TYPE_LABELS[group.type].zh}
        </h2>
        <div className="flex items-center gap-3">
          {showOpenAll && (
            <button
              type="button"
              onClick={onOpenAll}
              className="text-[10px] uppercase tracking-eyebrow font-medium text-ink-500 hover:text-claude-orange underline-offset-2 hover:underline"
            >
              仅看此类 →
            </button>
          )}
          <span className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium">
            {group.total} {group.total === 1 ? 'hit' : 'hits'}
          </span>
        </div>
      </header>
      <ul>
        {group.items.map((item, i) => (
          <ResultRow
            key={item.id}
            item={item}
            needle={needle}
            isCursor={cursor === cursorOffset + i}
          />
        ))}
      </ul>
    </section>
  );
}

function ResultRow({
  item,
  needle,
  isCursor,
}: {
  item: SearchItem;
  needle: string;
  isCursor: boolean;
}) {
  return (
    <li className="border-t border-cream-200 first:border-t-0">
      <Link
        href={item.href}
        className={[
          'flex items-center justify-between gap-4 px-5 py-3 transition-colors group',
          isCursor ? 'bg-claude-50' : 'hover:bg-cream-50/60',
        ].join(' ')}
        aria-current={isCursor ? 'true' : undefined}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm text-ink-900 group-hover:text-claude-orange truncate">
              {highlight(item.title, needle)}
            </span>
            {item.badge && (
              <span className="inline-flex items-center px-1.5 py-0.5 bg-cream-100 border border-cream-400 rounded-full text-[10px] text-ink-600 shrink-0">
                {item.badge}
              </span>
            )}
          </div>
          {item.subtitle && (
            <div className="text-[11px] text-ink-500 mt-0.5 truncate">
              {highlight(item.subtitle, needle)}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-[10px] text-ink-400 font-mono tabular-nums">
            {formatRelative(item.timestamp)}
          </span>
          <span
            className={[
              'transition-colors',
              isCursor ? 'text-claude-orange' : 'text-ink-300 group-hover:text-claude-orange',
            ].join(' ')}
            aria-hidden
          >
            →
          </span>
        </div>
      </Link>
    </li>
  );
}

function RecentShell({
  recent,
  onPick,
  onClear,
}: {
  recent: string[];
  onPick: (s: string) => void;
  onClear: () => void;
}) {
  if (recent.length === 0) {
    return (
      <EmptyShell
        icon="⌕"
        title="开始搜索"
        hint="输入关键词以跨多个表查询。提示:按 / 聚焦输入框,或在任意页面用 Cmd/Ctrl+K 唤起命令面板。"
      />
    );
  }
  return (
    <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden shadow-soft">
      <header className="px-5 py-3 border-b border-cream-200 flex items-center justify-between bg-cream-50/50">
        <h2 className="font-serif text-base text-ink-900 tracking-tightish">最近搜索</h2>
        <button
          type="button"
          onClick={onClear}
          className="text-[10px] uppercase tracking-eyebrow text-ink-500 hover:text-claude-orange"
        >
          清除
        </button>
      </header>
      <ul>
        {recent.map((s, i) => (
          <li key={s} className="border-t border-cream-200 first:border-t-0">
            <button
              type="button"
              onClick={() => onPick(s)}
              className="w-full text-left flex items-center justify-between gap-4 px-5 py-3 hover:bg-cream-50/60 transition-colors group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-ink-400 text-sm shrink-0" aria-hidden>↺</span>
                <span className="text-sm text-ink-800 group-hover:text-claude-orange truncate">{s}</span>
              </div>
              <span className="text-[10px] font-mono text-ink-400 shrink-0">#{i + 1}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="px-5 py-3 border-t border-cream-200 bg-cream-50/40 text-[11px] text-ink-500">
        小贴士:按 <kbd className="px-1 py-0.5 font-mono bg-white border border-cream-300 rounded text-[10px]">↑</kbd>{' '}
        <kbd className="px-1 py-0.5 font-mono bg-white border border-cream-300 rounded text-[10px]">↓</kbd> 在结果间移动,
        <kbd className="ml-1 px-1 py-0.5 font-mono bg-white border border-cream-300 rounded text-[10px]">Enter</kbd> 打开,
        <kbd className="ml-1 px-1 py-0.5 font-mono bg-white border border-cream-300 rounded text-[10px]">Esc</kbd> 清空。
      </div>
    </div>
  );
}

function NoResultsShell({
  query,
  hasActiveTypeFilter,
  onResetTypes,
  onShorten,
}: {
  query: string;
  hasActiveTypeFilter: boolean;
  onResetTypes: () => void;
  onShorten: () => void;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
      <div className="text-4xl mb-3 text-ink-400" aria-hidden>○</div>
      <div className="font-serif text-lg text-ink-900 mb-1">未找到与 “{query}” 匹配的结果</div>
      <div className="text-sm text-ink-500 max-w-md mx-auto leading-relaxed mb-5">
        没有命中。可以试试下面这些办法:
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {query.length > 3 && (
          <button
            type="button"
            onClick={onShorten}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-cream-400 bg-white text-xs text-ink-700 hover:border-claude-300 hover:text-claude-orange transition-colors"
          >
            ✂ 缩短关键词
          </button>
        )}
        {hasActiveTypeFilter && (
          <button
            type="button"
            onClick={onResetTypes}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-cream-400 bg-white text-xs text-ink-700 hover:border-claude-300 hover:text-claude-orange transition-colors"
          >
            ⊘ 清除类型过滤
          </button>
        )}
        <Link
          href="/chat"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-cream-400 bg-white text-xs text-ink-700 hover:border-claude-300 hover:text-claude-orange transition-colors"
        >
          ✦ 问 Neptune 助手
        </Link>
      </div>
    </div>
  );
}

function EmptyShell({ icon, title, hint }: { icon: string; title: string; hint: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
      <div className="text-4xl mb-3 text-ink-400" aria-hidden>
        {icon}
      </div>
      <div className="font-serif text-lg text-ink-900 mb-1">{title}</div>
      <div className="text-sm text-ink-500 max-w-md mx-auto leading-relaxed">{hint}</div>
    </div>
  );
}

function ResultsSkeleton() {
  return (
    <div className="space-y-6">
      {[0, 1, 2].map((i) => (
        <div key={i} className="bg-white border border-cream-300 rounded-2xl overflow-hidden">
          <div className="px-5 py-3 border-b border-cream-200 bg-cream-50/50">
            <div className="h-4 w-32 bg-cream-200 rounded animate-pulse" />
          </div>
          <div className="p-5 space-y-3">
            <div className="h-4 w-3/5 bg-cream-200 rounded animate-pulse" />
            <div className="h-4 w-4/5 bg-cream-200 rounded animate-pulse" />
            <div className="h-4 w-2/5 bg-cream-200 rounded animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

function PageSkeleton() {
  return (
    <main className="px-6 sm:px-10 py-12 max-w-5xl mx-auto">
      <div className="h-8 w-48 bg-cream-200 rounded animate-pulse mb-3" />
      <div className="h-4 w-72 bg-cream-200 rounded animate-pulse mb-8" />
      <div className="h-14 bg-white border border-cream-300 rounded-2xl animate-pulse mb-5" />
      <div className="flex gap-2 mb-6">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-7 w-20 bg-cream-200 rounded-full animate-pulse" />
        ))}
      </div>
      <ResultsSkeleton />
    </main>
  );
}

function parseTypes(raw: string | null): Set<SearchType> {
  if (!raw) return new Set(ALL_TYPES);
  const tokens = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is SearchType => (ALL_TYPES as string[]).includes(s));
  return tokens.length ? new Set(tokens) : new Set(ALL_TYPES);
}

/**
 * Lightweight fuzzy boost: title-prefix > title-substring > subtitle > badge.
 * Returns a positive number to add to the server-provided score for re-ranking.
 */
function fuzzyBoost(item: SearchItem, needle: string): number {
  const n = needle.toLowerCase();
  const title = (item.title ?? '').toLowerCase();
  const sub = (item.subtitle ?? '').toLowerCase();
  const badge = (item.badge ?? '').toLowerCase();
  let boost = 0;
  if (title.startsWith(n)) boost += 100;
  else if (title.includes(n)) boost += 60;
  if (sub.includes(n)) boost += 15;
  if (badge.includes(n)) boost += 25;
  // tiny tie-break by length closeness so short exact matches win.
  if (title === n) boost += 200;
  return boost;
}

/** Highlight the first occurrence of `needle` inside `text`. Case-insensitive. */
function highlight(text: string, needle: string): React.ReactNode {
  if (!needle || !text) return text;
  const lower = text.toLowerCase();
  const n = needle.toLowerCase();
  const idx = lower.indexOf(n);
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-claude-100 text-claude-orange rounded-sm px-0.5 -mx-0.5">
        {text.slice(idx, idx + needle.length)}
      </mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function formatRelative(iso: string): string {
  try {
    const then = new Date(iso).getTime();
    const diff = Date.now() - then;
    if (diff < 0) return 'just now';
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day}d ago`;
    const month = Math.floor(day / 30);
    if (month < 12) return `${month}mo ago`;
    const yr = Math.floor(day / 365);
    return `${yr}y ago`;
  } catch {
    return iso.slice(0, 10);
  }
}
