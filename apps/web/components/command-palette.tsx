'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useShortcuts, modKeyLabel } from '@/hooks/use-shortcuts';
import { usePaletteState, useRecentEntities } from '@/hooks/use-command-palette';
import { ShortcutHelpModal } from '@/components/shortcut-help-modal';

type Item = {
  id: string;
  label: string;
  hint?: string;
  group: 'nav' | 'recent' | 'action' | 'search';
  href?: string;
  onSelect?: () => void;
  keywords?: string;
  /** Optional keyboard shortcut hint shown on the right side of the row, e.g. ["⌘", "K"] */
  shortcut?: string[];
};

const RECENT_SEARCH_KEY = 'neptune:search:recent';
const RECENT_SEARCH_MAX = 5;

function readRecentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string').slice(0, RECENT_SEARCH_MAX);
  } catch {
    return [];
  }
}

/** All sidebar destinations — kept in sync with apps/web/app/(app)/layout.tsx NAV_SECTIONS. */
const NAV_DESTINATIONS: ReadonlyArray<{ href: string; key: string }> = [
  { href: '/chat',                    key: 'chat' },
  { href: '/dashboard',               key: 'dashboard' },
  { href: '/studio',                  key: 'studio' },
  { href: '/workflows',               key: 'workflows' },
  { href: '/workflow-engine',         key: 'workflowEngine' },
  { href: '/amazon',                  key: 'amazon' },
  { href: '/publish',                 key: 'publish' },
  { href: '/email',                   key: 'email' },
  { href: '/knowledge',               key: 'knowledge' },
  { href: '/settings/memory',         key: 'memory' },
  { href: '/settings/analytics',      key: 'analytics' },
  { href: '/keyword-intel',           key: 'keywordIntel' },
  { href: '/review-mining',           key: 'reviewMining' },
  { href: '/ppc-autopilot',           key: 'ppcAutopilot' },
  { href: '/opportunity-finder',      key: 'opportunityFinder' },
  { href: '/profit-pulse',            key: 'profitPulse' },
  { href: '/listing-studio',          key: 'listingStudio' },
  { href: '/settings/integrations',   key: 'integrations' },
  { href: '/settings/subscription',   key: 'subscription' },
  { href: '/settings/billing',        key: 'billing' },
  { href: '/settings/quota',          key: 'quota' },
  { href: '/settings/branding',       key: 'branding' },
  { href: '/settings/audit',          key: 'audit' },
  { href: '/settings/compliance',     key: 'compliance' },
  { href: '/settings/admin',          key: 'admin' },
];

export function CommandPalette() {
  const router = useRouter();
  const t = useTranslations('palette');
  const tNav = useTranslations('nav');
  const tHelp = useTranslations('help');

  const { open, show, hide } = usePaletteState();
  const [helpOpen, setHelpOpen] = useState(false);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const recents = useRecentEntities();
  const [recentSearches, setRecentSearches] = useState<string[]>([]);

  // global shortcut bindings — stable ref via useMemo
  const bindings = useMemo(
    () => [
      { key: 'k', mod: true, allowInEditable: true, handler: () => show() },
      { key: '?', shift: true, handler: () => setHelpOpen(true) },
      { key: '/', handler: () => show() },
    ],
    [show],
  );
  useShortcuts(bindings);

  // reset cursor + focus on open; rehydrate recent searches every open so
  // a query saved in /search shows up here on the next Cmd+K.
  useEffect(() => {
    if (open) {
      setQ('');
      setCursor(0);
      setRecentSearches(readRecentSearches());
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  // Build the unified item list (search + actions + recent + nav). Filtered later.
  const allItems = useMemo<Item[]>(() => {
    const nav: Item[] = NAV_DESTINATIONS.map((d) => ({
      id: `nav:${d.href}`,
      label: tNav(d.key),
      hint: d.href,
      group: 'nav',
      href: d.href,
      keywords: `${d.href} ${d.key}`,
    }));
    const recent: Item[] = recents.slice(0, 12).map((r) => ({
      id: `recent:${r.kind}:${r.id}`,
      label: r.label,
      hint: t(`recentKind.${r.kind}`),
      group: 'recent',
      href: r.href,
      keywords: `${r.kind} ${r.id}`,
    }));
    const searches: Item[] = recentSearches.map((s) => ({
      id: `search:${s}`,
      label: s,
      hint: '/search',
      group: 'search',
      href: `/search?q=${encodeURIComponent(s)}`,
      keywords: `search ${s}`,
    }));
    const actions: Item[] = [
      {
        id: 'action:help',
        label: t('actionHelp'),
        hint: '?',
        group: 'action',
        onSelect: () => { hide(); setHelpOpen(true); },
        keywords: 'help shortcuts ? 帮助 快捷键',
        shortcut: ['?'],
      },
      {
        id: 'action:new-chat',
        label: t('actionNewChat'),
        hint: '/chat',
        group: 'action',
        href: '/chat',
        keywords: 'new chat 新建对话',
        shortcut: ['G', 'C'],
      },
      {
        id: 'action:universal-search-page',
        label: '打开全局搜索',
        hint: '/search',
        group: 'action',
        href: '/search',
        keywords: 'search universal everything 搜索 全局',
        shortcut: ['/'],
      },
      {
        id: 'action:integrations',
        label: t('actionIntegrations'),
        hint: '/settings/integrations',
        group: 'action',
        href: '/settings/integrations',
        keywords: 'integrations connect 集成 连接',
      },
    ];
    return [...actions, ...searches, ...recent, ...nav];
  }, [recents, recentSearches, t, tNav, hide]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return allItems.slice(0, 30);
    const matches = allItems
      .filter((it) => {
        const hay = `${it.label} ${it.hint ?? ''} ${it.keywords ?? ''}`.toLowerCase();
        return hay.includes(needle);
      })
      .slice(0, 28);
    // Always pin a "Search everything for '<q>' →" action at the top so
    // typing a query that doesn't match any nav/recent still has a path to
    // the universal-search page. Hitting Enter on the empty-state defaults
    // to this entry, which mirrors how OS-level search palettes behave.
    const universalAction: Item = {
      id: 'action:universal-search',
      label: `${t('searchEverythingFor')} "${q.trim()}" →`,
      hint: '/search',
      group: 'action',
      href: `/search?q=${encodeURIComponent(q.trim())}`,
      keywords: 'universal search everything 全局 搜索',
    };
    return [universalAction, ...matches];
  }, [q, allItems, t]);

  // keep cursor in range
  useEffect(() => {
    if (cursor >= filtered.length) setCursor(0);
  }, [filtered.length, cursor]);

  const select = (it: Item, opts?: { newTab?: boolean }) => {
    if (it.onSelect) { it.onSelect(); return; }
    if (it.href) {
      if (opts?.newTab) {
        window.open(it.href, '_blank', 'noopener,noreferrer');
        return;
      }
      hide();
      router.push(it.href);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(filtered.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setCursor(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setCursor(Math.max(0, filtered.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = filtered[cursor];
      if (it) select(it, { newTab: e.metaKey || e.ctrlKey });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // Esc once clears a typed query, Esc again closes — matches Linear/Notion.
      if (q) setQ('');
      else hide();
    }
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-start justify-center pt-24 px-4 bg-ink-900/40 backdrop-blur-sm animate-fade-up"
          onClick={hide}
          role="dialog"
          aria-modal="true"
          aria-label={t('title')}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-white border border-cream-400 rounded-2xl shadow-lift overflow-hidden"
          >
            <div className="flex items-center gap-2 px-4 py-3 border-b border-cream-200">
              <span aria-hidden className="text-ink-400 text-sm">⌕</span>
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => { setQ(e.target.value); setCursor(0); }}
                onKeyDown={onKey}
                placeholder={t('placeholder')}
                className="flex-1 bg-transparent outline-none text-sm text-ink-800 placeholder:text-ink-400"
              />
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-cream-100 border border-cream-400 rounded text-ink-500">
                Esc
              </kbd>
            </div>
            <div className="max-h-[50vh] overflow-y-auto py-2">
              {filtered.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-ink-400">{t('empty')}</div>
              ) : (
                <PaletteList items={filtered} cursor={cursor} onSelect={select} onHover={setCursor} t={t} />
              )}
            </div>
            <div className="px-4 py-2 border-t border-cream-200 bg-cream-50/60 text-[10px] text-ink-500 flex items-center justify-between gap-3 flex-wrap">
              <span className="flex items-center gap-3 flex-wrap">
                <span className="flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">↑</kbd>
                  <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">↓</kbd>
                  {t('navigate')}
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">Enter</kbd>
                  {t('select')}
                </span>
                <span className="hidden md:flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">{modKeyLabel()}</kbd>
                  <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">Enter</kbd>
                  新标签页
                </span>
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">{modKeyLabel()}</kbd>
                <kbd className="px-1.5 py-0.5 font-mono bg-white border border-cream-400 rounded">K</kbd>
                {t('toToggle')}
              </span>
            </div>
          </div>
        </div>
      )}
      <ShortcutHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}

const GROUP_FALLBACK_LABELS: Record<Item['group'], string> = {
  action: 'Quick actions',
  search: 'Recent searches',
  recent: 'Recent',
  nav: 'Go to',
};

const GROUP_ICONS: Record<Item['group'], string> = {
  action: '▸',
  search: '⌕',
  recent: '↺',
  nav: '→',
};

function PaletteList({
  items, cursor, onSelect, onHover, t,
}: {
  items: Item[];
  cursor: number;
  onSelect: (it: Item) => void;
  onHover: (i: number) => void;
  t: (key: string) => string;
}) {
  // group while preserving filter order
  const groups: Array<{ key: Item['group']; items: Array<{ it: Item; idx: number }> }> = [];
  items.forEach((it, idx) => {
    const last = groups[groups.length - 1];
    if (last && last.key === it.group) last.items.push({ it, idx });
    else groups.push({ key: it.group, items: [{ it, idx }] });
  });
  return (
    <>
      {groups.map((g) => {
        let label: string;
        try {
          label = t(`group.${g.key}`);
          // next-intl may return the raw key for missing entries.
          if (label === `group.${g.key}` || !label) label = GROUP_FALLBACK_LABELS[g.key];
        } catch {
          label = GROUP_FALLBACK_LABELS[g.key];
        }
        return (
          <div key={g.key} className="mb-1">
            <div className="px-4 py-1 text-[10px] uppercase tracking-wider text-ink-400 font-medium flex items-center gap-1.5">
              <span aria-hidden className="text-ink-300">{GROUP_ICONS[g.key]}</span>
              {label}
              <span className="text-ink-300 font-mono tabular-nums ml-auto">{g.items.length}</span>
            </div>
            {g.items.map(({ it, idx }) => {
              const active = idx === cursor;
              return (
                <button
                  key={it.id}
                  type="button"
                  onMouseEnter={() => onHover(idx)}
                  onClick={() => onSelect(it)}
                  className={[
                    'w-full text-left px-4 py-2 flex items-center justify-between gap-3 transition-colors',
                    active ? 'bg-claude-50 text-ink-900' : 'text-ink-700 hover:bg-cream-50',
                  ].join(' ')}
                  aria-current={active ? 'true' : undefined}
                >
                  <span className="text-sm truncate flex-1">{it.label}</span>
                  <span className="flex items-center gap-2 shrink-0">
                    {it.shortcut && it.shortcut.length > 0 && (
                      <span className="hidden sm:flex items-center gap-0.5">
                        {it.shortcut.map((k, i) => (
                          <kbd
                            key={i}
                            className={[
                              'px-1.5 py-0.5 text-[10px] font-mono border rounded',
                              active
                                ? 'bg-white border-claude-200 text-claude-orange'
                                : 'bg-cream-50 border-cream-400 text-ink-500',
                            ].join(' ')}
                          >
                            {k}
                          </kbd>
                        ))}
                      </span>
                    )}
                    {it.hint && (
                      <span className="text-[10px] font-mono text-ink-400 truncate max-w-[40%]">{it.hint}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
