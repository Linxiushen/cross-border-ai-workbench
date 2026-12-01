'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import {
  PageHeader,
  Chip,
  LoadingRow,
  EmptyState,
  Button,
} from '@/components/ui/primitives';

/**
 * /marketplace — gallery of published workflows / prompts / custom MCP tools.
 *
 * Tabs across the top to pick a type; search box + popular-tags strip below.
 * Each card is a link to the detail page where install lives. We intentionally
 * keep install OFF the list page — installing accidentally from a thumbnail is
 * an annoying UX failure mode.
 */

type ListingType = 'all' | 'workflow' | 'prompt' | 'custom_mcp';

interface Listing {
  id: string;
  listingType: 'workflow' | 'prompt' | 'custom_mcp';
  srcTenantId: string;
  srcResourceId: string;
  name: string;
  description: string;
  tags: string[];
  icon: string | null;
  authorName: string | null;
  status: string;
  installs: number;
  publishedAt: string | null;
}

const TYPE_OPTIONS: Array<{ key: ListingType; tKey: string }> = [
  { key: 'all', tKey: 'tabAll' },
  { key: 'workflow', tKey: 'tabWorkflow' },
  { key: 'prompt', tKey: 'tabPrompt' },
  { key: 'custom_mcp', tKey: 'tabCustomMcp' },
];

function MarketplacePageInner() {
  const t = useTranslations('marketplace');

  const [items, setItems] = useState<Listing[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<ListingType>('all');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string>('');

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams();
      if (type !== 'all') params.set('type', type);
      if (query.trim()) params.set('q', query.trim());
      if (tag) params.set('tag', tag);
      try {
        const token = getToken();
        const res = await fetch(`/api/v1/marketplace?${params}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = (await res.json()) as Listing[];
        setItems(j);
      } catch (e: any) {
        if (e?.name !== 'AbortError') {
          setError(e?.message ?? 'load failed');
          toast.error(t('loadFailed'));
        }
      } finally {
        setLoading(false);
      }
    },
    [type, query, tag, t],
  );

  // 250ms debounce on query so we don't fire on every keystroke.
  useEffect(() => {
    const ctrl = new AbortController();
    const id = setTimeout(() => load(ctrl.signal), 250);
    return () => {
      ctrl.abort();
      clearTimeout(id);
    };
  }, [load]);

  /** Roll up every visible listing's tags so we can offer them as quick filters. */
  const popularTags = useMemo(() => {
    if (!items) return [] as Array<{ tag: string; n: number }>;
    const counts = new Map<string, number>();
    for (const it of items) for (const tg of it.tags) counts.set(tg, (counts.get(tg) ?? 0) + 1);
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([tag, n]) => ({ tag, n }));
  }, [items]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      <PageHeader eyebrow={t('eyebrow')} title={t('title')} subtitle={t('subtitle')} />

      {/* Type tabs */}
      <div className="mb-6 flex items-center gap-2 border-b border-cream-300 overflow-x-auto">
        {TYPE_OPTIONS.map((o) => (
          <button
            key={o.key}
            onClick={() => setType(o.key)}
            className={[
              'px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px whitespace-nowrap',
              'focus:outline-none focus-visible:shadow-ringClaude',
              type === o.key
                ? 'border-claude-orange text-ink-900'
                : 'border-transparent text-ink-500 hover:text-ink-800',
            ].join(' ')}
          >
            {t(o.tKey)}
          </button>
        ))}
      </div>

      {/* Search + tags */}
      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:w-80">
          <input
            type="search"
            aria-label={t('searchPlaceholder')}
            placeholder={t('searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-white border border-cream-400 rounded-lg text-sm text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude"
          />
          <span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 text-sm">
            ⌕
          </span>
        </div>

        {popularTags.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <TagPill label={t('allTags')} active={!tag} onClick={() => setTag('')} />
            {popularTags.map((pt) => (
              <TagPill
                key={pt.tag}
                label={`#${pt.tag} (${pt.n})`}
                active={tag === pt.tag}
                onClick={() => setTag(pt.tag)}
              />
            ))}
          </div>
        )}
      </div>

      {loading && !items ? (
        <LoadingRow label={t('loading')} />
      ) : error ? (
        <EmptyState icon="⚠" title={t('loadFailed')} hint={error} />
      ) : !items || items.length === 0 ? (
        <EmptyState
          icon="✷"
          title={t('emptyTitle')}
          hint={t('emptyHint')}
          action={
            tag || query || type !== 'all' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery('');
                  setTag('');
                  setType('all');
                }}
              >
                {t('clearFilters')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {items.map((it) => (
            <ListingCard key={it.id} listing={it} />
          ))}
        </div>
      )}
    </main>
  );
}

export default function MarketplacePage() {
  return (
    <Suspense fallback={<LoadingRow label="Loading marketplace…" />}>
      <MarketplacePageInner />
    </Suspense>
  );
}

/* ───────────── sub-components ───────────── */

function TagPill({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={[
        'px-3 py-1.5 text-xs rounded-full border font-medium transition-colors',
        'focus:outline-none focus-visible:shadow-ringClaude',
        active
          ? 'bg-ink-900 text-cream-50 border-ink-900'
          : 'bg-white text-ink-600 border-cream-400 hover:border-ink-400 hover:bg-cream-50',
      ].join(' ')}
    >
      {label}
    </button>
  );
}

function ListingCard({ listing }: { listing: Listing }) {
  const t = useTranslations('marketplace');
  return (
    <Link
      href={`/marketplace/${listing.id}`}
      className="group text-left bg-white border border-cream-400 rounded-2xl p-5 flex flex-col min-h-[220px] relative transition-all duration-200 hover:border-ink-200 hover:shadow-lift hover:-translate-y-0.5 focus:outline-none focus-visible:shadow-ringClaude"
    >
      <div className="flex items-start justify-between mb-4">
        <div
          className="w-11 h-11 rounded-lg flex items-center justify-center font-serif text-base text-white shadow-soft bg-ink-800"
          aria-hidden
        >
          {listing.icon || listing.name.slice(0, 2).toUpperCase()}
        </div>
        <Chip tone="orange">{labelForType(listing.listingType, t)}</Chip>
      </div>

      <div className="mb-3 flex-1">
        <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish break-all">
          {listing.name}
        </h3>
        <p className="text-xs text-ink-500 leading-relaxed line-clamp-3">
          {listing.description || t('noDescription')}
        </p>
      </div>

      {listing.tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          {listing.tags.slice(0, 5).map((tg) => (
            <span
              key={tg}
              className="text-[10px] uppercase tracking-wider text-ink-500 bg-cream-100 px-2 py-0.5 rounded"
            >
              #{tg}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-ink-500 pt-3 border-t border-cream-200">
        <span>{listing.authorName ?? t('anonymousAuthor')}</span>
        <span className="tabular-nums">
          {listing.installs} {t('installsSuffix')}
        </span>
      </div>

      <div
        aria-hidden
        className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
      />
    </Link>
  );
}

function labelForType(t: 'workflow' | 'prompt' | 'custom_mcp', tr: (k: string) => string) {
  switch (t) {
    case 'workflow':
      return tr('tabWorkflow');
    case 'prompt':
      return tr('tabPrompt');
    case 'custom_mcp':
      return tr('tabCustomMcp');
  }
}
