'use client';

/**
 * NodePalette —— Coze 风的节点目录调色板。
 *
 * 50+ 个意图驱动的 preset(全部映射真实 featureCode),按类别折叠,顶部搜索框。
 * 拖到画布添加节点 / 点击也能添加。
 *
 * 配套 lib/studio/node-catalog 的 NODE_CATALOG 数据。
 */

import { useMemo, useState } from 'react';
import {
  NODE_CATALOG, CATEGORY_META, CATEGORY_ORDER,
  groupCatalog, searchCatalog, TOTAL_PRESETS,
  type NodeCategory, type NodePreset,
} from '@/lib/studio/node-catalog';

interface Props {
  /** 拖入画布的回调(preset id) */
  onPick: (preset: NodePreset, source: 'click' | 'drag') => void;
  /** 自定义目录(测试 / 自定义场景);默认用 NODE_CATALOG */
  catalog?: NodePreset[];
}

const LS_KEY = 'neptune_studio_palette_state_v1';
interface PaletteUiState {
  collapsed: Partial<Record<NodeCategory, boolean>>;
  pinnedCat?: NodeCategory | 'all';
}

function loadUiState(): PaletteUiState {
  if (typeof localStorage === 'undefined') return { collapsed: {} };
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { collapsed: {} };
    return JSON.parse(raw);
  } catch {
    return { collapsed: {} };
  }
}
function saveUiState(s: PaletteUiState) {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch {}
}

export function NodePalette({ onPick, catalog = NODE_CATALOG }: Props) {
  const [query, setQuery] = useState('');
  const [uiState, setUiState] = useState<PaletteUiState>(() => loadUiState());
  const [dragId, setDragId] = useState<string | null>(null);
  // 仅类别筛选 chip(单选)
  const [activeCat, setActiveCat] = useState<NodeCategory | 'all'>(uiState.pinnedCat ?? 'all');

  // 应用 chip 筛选 + 搜索
  const filtered = useMemo(() => {
    let list = catalog;
    if (activeCat !== 'all') list = list.filter((p) => p.category === activeCat);
    return searchCatalog(query, list);
  }, [catalog, activeCat, query]);

  // 分组渲染
  const groups = useMemo(() => groupCatalog(filtered), [filtered]);

  function toggleCat(c: NodeCategory) {
    setUiState((prev) => {
      const next = { ...prev, collapsed: { ...prev.collapsed, [c]: !prev.collapsed[c] } };
      saveUiState(next);
      return next;
    });
  }

  function pickCat(c: NodeCategory | 'all') {
    setActiveCat(c);
    setUiState((prev) => {
      const next = { ...prev, pinnedCat: c };
      saveUiState(next);
      return next;
    });
  }

  function startDrag(e: React.DragEvent, p: NodePreset) {
    setDragId(p.id);
    // 把 preset id + featureCode 都塞进 dataTransfer;落点端可以择优
    e.dataTransfer.setData('application/x-neptune-preset-id', p.id);
    e.dataTransfer.setData('application/x-neptune-feature', p.featureCode);
    e.dataTransfer.setData('text/plain', p.featureCode);
    e.dataTransfer.effectAllowed = 'copy';
    // 自定义拖影
    const ghost = document.createElement('div');
    ghost.innerHTML = `<span style="opacity:.6;margin-right:6px;">↳</span>${p.label}`;
    ghost.style.cssText =
      'position:fixed;top:-1000px;left:-1000px;padding:6px 12px;background:#1F1E1D;color:#FAF9F5;border-radius:8px;font:13px ui-sans-serif,system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.25);pointer-events:none;white-space:nowrap;';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 16, 16);
    setTimeout(() => document.body.removeChild(ghost), 0);
  }

  return (
    <aside className="material-card flex min-h-0 w-60 shrink-0 flex-col overflow-hidden rounded-[24px]">
      {/* 顶部:标题 + 搜索 + 类别 chip */}
      <div className="shrink-0 space-y-3 px-4 pb-3 pt-5">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-ink-800">
            能力库 <span className="text-ink-400 normal-case ml-1 tabular-nums">{filtered.length}/{TOTAL_PRESETS}</span>
          </div>
        </div>

        {/* 搜索 */}
        <div className="relative">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索能力节点"
            placeholder="搜索节点…"
            className="material-inset h-10 w-full rounded-full border border-transparent pl-8 pr-3 text-xs
                       focus:outline-none focus:border-claude-500 focus:shadow-ringClaude transition-all"
          />
          <svg
            width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden
            className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
          {query && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-400 hover:text-ink-700 px-1 leading-none"
              aria-label="清空搜索"
            >
              ✕
            </button>
          )}
        </div>

        {/* 类别 chip */}
        <div className="flex flex-wrap gap-1">
          <CatChip active={activeCat === 'all'} onClick={() => pickCat('all')} color="#1F1E1D" emoji="✦" label="全部" />
          {CATEGORY_ORDER.map((k) => (
            <CatChip
              key={k}
              active={activeCat === k}
              onClick={() => pickCat(k)}
              color={CATEGORY_META[k].color}
              emoji={CATEGORY_META[k].emoji}
              label={CATEGORY_META[k].label}
            />
          ))}
        </div>

        <div className="text-[10px] text-ink-400 leading-snug">
          点击或<span className="text-claude-orange">拖到画布</span>都行 · 鼠标悬停看 prompt 预览
        </div>
      </div>

      {/* 分组列表 */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-4">
        {groups.length === 0 && (
          <div className="px-3 py-10 text-center text-[11px] text-ink-400">没找到匹配的节点</div>
        )}
        {groups.map(({ cat, items }) => {
          const collapsed = uiState.collapsed[cat.key] ?? false;
          return (
            <div key={cat.key}>
              <button
                onClick={() => toggleCat(cat.key)}
                className="w-full flex items-center justify-between px-1.5 py-1 text-left group"
              >
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: cat.color }}>
                  <span aria-hidden>{cat.emoji}</span>
                  {cat.label}
                  <span className="text-ink-400 font-normal ml-0.5 tabular-nums">({items.length})</span>
                </span>
                <span className={`text-ink-400 text-[10px] transition-transform ${collapsed ? '-rotate-90' : ''}`}>▾</span>
              </button>
              {!collapsed && (
                <div className="mt-2 space-y-2">
                  {items.map((p) => (
                    <PresetItem
                      key={p.id}
                      p={p}
                      dragging={dragId === p.id}
                      onDragStart={(e) => startDrag(e, p)}
                      onDragEnd={() => setDragId(null)}
                      onClick={() => onPick(p, 'click')}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

// ─── 类别 chip ────────────────────────────────────────────
function CatChip({
  active, onClick, color, emoji, label,
}: { active: boolean; onClick: () => void; color: string; emoji: string; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-7 items-center gap-1 px-2.5 py-1 text-[10px] rounded-full border transition-all
                  ${active
                    ? 'bg-ink-900 border-ink-900 text-white shadow-soft'
                    : 'bg-cream-100 text-ink-600 border-transparent hover:border-ink-300 hover:text-ink-900'
                  }`}
      aria-pressed={active}
    >
      <span aria-hidden style={active ? undefined : { color }}>{emoji}</span>
      {label}
    </button>
  );
}

// ─── 单个 preset 卡 ─────────────────────────────────────────
function PresetItem({
  p, dragging,
  onDragStart, onDragEnd, onClick,
}: {
  p: NodePreset;
  dragging: boolean;
  onDragStart: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onClick: () => void;
}) {
  const cat = CATEGORY_META[p.category];
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      title={p.prompt ? `${p.hint}\n\nprompt: ${p.prompt.slice(0, 140)}${p.prompt.length > 140 ? '…' : ''}` : p.hint}
      className={`group relative w-full text-left px-3 py-3 rounded-2xl transition-all duration-150 cursor-grab active:cursor-grabbing select-none
                  border border-white/70 shadow-soft ${p.category === 'product' ? 'tone-mint' : p.category === 'model' ? 'tone-lavender' : p.category === 'video' ? 'tone-butter' : 'tone-peach'}
                  focus-visible:outline-none focus-visible:shadow-ringClaude
                  hover:border-claude-300 hover:-translate-y-[1px] hover:shadow-soft
                  ${dragging ? 'opacity-40 scale-[0.98]' : ''}`}
    >
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="w-1 h-3 rounded-full shrink-0" style={{ background: cat.color }} />
        <div className="text-[12px] font-medium text-ink-900 leading-tight truncate flex-1 pointer-events-none">
          {p.label}
        </div>
        <span aria-hidden className="text-ink-300 group-hover:text-ink-500 text-[11px] leading-none select-none">⋮⋮</span>
      </div>
      <div className="text-[10px] text-ink-500 mt-0.5 leading-snug line-clamp-2 pointer-events-none">
        {p.hint}
      </div>
    </div>
  );
}
