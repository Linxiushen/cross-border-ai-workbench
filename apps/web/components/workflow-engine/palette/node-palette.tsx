'use client';

/**
 * NodePalette (v2) —— 工作流画布左侧节点目录.
 *
 * 升级点:
 *   - 类别按 CATEGORY_ORDER 排列, agentic 在前
 *   - 顶部搜索:跨类别命中, 用 Ctrl/⌘+/ 聚焦
 *   - 命中即收起空类别; 每条目支持拖放(HTML5 dragstart, 由 canvas 接住)
 *   - 折叠记忆:每个类别独立 collapsed 状态, sessionStorage 持久(同标签页生效)
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogAction } from '@/lib/workflow-engine-meta';
import {
  PALETTE_CATEGORIES, CATEGORY_ORDER, CATEGORY_GLYPH, STICKY_TYPE,
  paletteCategoryOf, paletteLabelOf, paletteColorOf, matchesQuery,
} from './palette-categories';

const COLLAPSED_KEY = 'neptune:palette-collapsed-v2';

interface Props {
  catalog: CatalogAction[];
  onAdd: (type: string) => void;
  /** 拖入画布时:画布会调用 store.addNode, 这里只暴露 dragstart payload */
  onDragStart?: (type: string) => void;
  className?: string;
}

interface DisplayItem {
  type: string;
  label: string;
  description?: string;
  avgDurationSec?: number;
}

export function NodePalette({ catalog, onAdd, onDragStart, className }: Props) {
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try { return JSON.parse(sessionStorage.getItem(COLLAPSED_KEY) || '{}'); } catch { return {}; }
  });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try { sessionStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)); } catch { /* ignore */ }
  }, [collapsed]);

  // Ctrl/⌘+/ 聚焦搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        const t = e.target as HTMLElement;
        if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName)) return;
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 把 catalog → 按 category 分组, 再注入 sticky 伪节点
  const grouped = useMemo(() => {
    const byCat = new Map<string, DisplayItem[]>();
    for (const a of catalog) {
      const cat = paletteCategoryOf(a.type);
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat)!.push({
        type: a.type,
        label: paletteLabelOf(a.type),
        description: a.description,
        avgDurationSec: a.avgDurationSec,
      });
    }
    // sticky 强行放到 io 类别
    if (!byCat.has('io')) byCat.set('io', []);
    byCat.get('io')!.push({ type: STICKY_TYPE, label: '便签', description: '画布注释, 不参与执行' });

    return CATEGORY_ORDER
      .map((key) => ({
        category: PALETTE_CATEGORIES[key],
        items: (byCat.get(key) ?? []).sort((a, b) => a.label.localeCompare(b.label, 'zh')),
      }))
      .filter((g) => g.items.length > 0);
  }, [catalog]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return grouped;
    return grouped
      .map((g) => ({
        ...g,
        items: g.items.filter((it) => matchesQuery(it.type, it.label, it.description, q)),
      }))
      .filter((g) => g.items.length > 0);
  }, [grouped, query]);

  const totalShown = filtered.reduce((s, g) => s + g.items.length, 0);

  return (
    <aside
      className={
        'material-card flex min-h-0 flex-col rounded-[24px] overflow-hidden ' +
        (className ?? '')
      }
    >
      <div className="px-4 pb-3 pt-4">
        <div className="mb-3 text-sm font-semibold text-ink-800">节点目录</div>
        <div className="relative">
          <input
            ref={inputRef}
            value={query}
            aria-label="搜索工作流节点"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索节点…"
            className="material-inset h-10 w-full rounded-full border border-transparent px-3 text-xs outline-none focus:border-claude-orange focus:shadow-ringClaude"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 text-sm leading-none"
            >×</button>
          )}
        </div>
        {query && (
          <div className="text-[10px] text-ink-400 mt-1">{totalShown} 项命中</div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {filtered.length === 0 ? (
          <div className="text-[11px] text-ink-400 px-1">无匹配节点</div>
        ) : (
          filtered.map((g) => {
            const isCollapsed = !!collapsed[g.category.key] && !query;
            return (
              <div key={g.category.key}>
                <button
                  type="button"
                  onClick={() => setCollapsed((c) => ({ ...c, [g.category.key]: !c[g.category.key] }))}
                  className="w-full text-left flex items-center gap-1.5 mb-1 text-[10px] font-medium hover:text-ink-700"
                  style={{ color: g.category.color }}
                  title={g.category.hint}
                >
                  <span className="text-sm leading-none" aria-hidden>
                    {CATEGORY_GLYPH[g.category.key]}
                  </span>
                  <span className="flex-1">{g.category.label}</span>
                  <span className="text-ink-400">{g.items.length}</span>
                  <span className="text-ink-300">{isCollapsed ? '▸' : '▾'}</span>
                </button>
                {!isCollapsed && (
                  <div className="space-y-2">
                    {g.items.map((it) => (
                      <PaletteItem
                        key={it.type}
                        type={it.type}
                        label={it.label}
                        description={it.description}
                        avgDurationSec={it.avgDurationSec}
                        onAdd={() => onAdd(it.type)}
                        onDragStart={() => onDragStart?.(it.type)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

function PaletteItem({
  type, label, description, avgDurationSec, onAdd, onDragStart,
}: {
  type: string; label: string; description?: string; avgDurationSec?: number;
  onAdd: () => void; onDragStart: () => void;
}) {
  const color = paletteColorOf(type);
  const category = paletteCategoryOf(type);
  return (
    <button
      type="button"
      onClick={onAdd}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-neptune-node', type);
        e.dataTransfer.effectAllowed = 'copy';
        onDragStart();
      }}
      title={description || label}
      className={`group flex w-full items-center gap-2 rounded-2xl border border-white/70 px-3 py-3 text-left text-xs transition-shadow hover:shadow-soft ${category === 'agentic' || category === 'llm' ? 'tone-lavender' : category === 'control' ? 'tone-butter' : category === 'data' ? 'tone-mint' : 'tone-peach'}`}
    >
      <span
        className="w-1.5 h-1.5 rounded-full flex-shrink-0"
        style={{ background: color }}
        aria-hidden
      />
      <span className="flex-1 truncate">{label}</span>
      {avgDurationSec ? (
        <span className="text-[9px] text-ink-300 group-hover:text-ink-500 font-mono">{avgDurationSec}s</span>
      ) : null}
    </button>
  );
}
