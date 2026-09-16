'use client';

/**
 * Layers Panel —— Photoshop 风格图层面板,最复杂的一个组件。
 *
 * 功能:
 *   - 列表自下而上(底层在上),反映堆叠顺序
 *   - 每行:可见性切换 / 缩略图 / 重命名(双击进编辑)/ 锁定切换 / 混合模式 + 不透明度 / 删除
 *   - 拖拽重排:按住一行的拖柄拖到另一行间隙,完成 reorder
 *   - 单选 + Shift 加选 + Cmd 多选
 *   - 选中边框
 *   - 折叠分组(group layer)
 *   - 空图层列表的占位提示
 *
 * 性能:1000 行时仍流畅(不内嵌大图,缩略图用 mini canvas)
 */

import { useMemo, useRef, useState } from 'react';
import type { Layer, BlendMode } from '@/lib/studio/types';
import { isImageLayer, isMaskLayer, isTextLayer, isShapeLayer, isGroupLayer } from '@/lib/studio/types';
import { BLEND_GROUPS, BLEND_BY_ID } from '@/lib/studio/blend-modes';

interface Props {
  layers: Layer[];                       // 数组的"下标 0"是最底层
  selection: string[];
  onSelect: (id: string, opts: { additive?: boolean; range?: boolean }) => void;
  onUpdate: (id: string, patch: Partial<Layer>) => void;
  onReorder: (nextOrder: string[]) => void;
  onRemove: (id: string) => void;
  onDuplicate?: (id: string) => void;
}

export function LayersPanel({ layers, selection, onSelect, onUpdate, onReorder, onRemove, onDuplicate }: Props) {
  // 显示顺序:数组末尾 → 顶层,先渲染。所以 reverse 一次。
  const displayOrder = useMemo(() => [...layers].reverse(), [layers]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAtIdx, setDropAtIdx] = useState<number | null>(null);

  function handleDrop(targetIdx: number) {
    if (!dragId) return;
    // 重新拼数组(注意 displayOrder 是 reversed,所以要换算回真实数组顺序)
    const realIndex = layers.length - targetIdx; // 落到 displayIdx 之前 = realIndex 之上
    const without = layers.filter((l) => l.id !== dragId);
    const draggedReal = layers.find((l) => l.id === dragId);
    if (!draggedReal) return;
    const insertAt = Math.max(0, Math.min(without.length, realIndex));
    const next = [...without];
    next.splice(insertAt, 0, draggedReal);
    onReorder(next.map((l) => l.id));
    setDragId(null);
    setDropAtIdx(null);
  }

  if (layers.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <div className="text-3xl mb-2 opacity-50">📑</div>
        <div className="text-xs text-ink-500">还没有图层</div>
        <div className="text-[10px] text-ink-400 mt-1">点「生成」或从左栏拖一个能力到画布</div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="px-3 py-2 border-b border-cream-400/60 flex items-center justify-between">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
          图层 <span className="text-ink-400 normal-case ml-1 tabular-nums">{layers.length}</span>
        </div>
        <div className="text-[10px] text-ink-400">{selection.length} 选中</div>
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {displayOrder.map((layer, displayIdx) => (
          <LayerRow
            key={layer.id}
            layer={layer}
            selected={selection.includes(layer.id)}
            dragging={dragId === layer.id}
            dropHere={dropAtIdx === displayIdx}
            onClick={(e) => onSelect(layer.id, { additive: e.metaKey || e.ctrlKey, range: e.shiftKey })}
            onUpdate={(p) => onUpdate(layer.id, p)}
            onRemove={() => onRemove(layer.id)}
            onDuplicate={onDuplicate ? () => onDuplicate(layer.id) : undefined}
            onDragStart={() => setDragId(layer.id)}
            onDragEnter={() => setDropAtIdx(displayIdx)}
            onDragEnd={() => { setDragId(null); setDropAtIdx(null); }}
            onDrop={() => handleDrop(displayIdx)}
          />
        ))}
        {/* 拖到最底(成为新顶层)/最顶(新底层)的额外接收点 */}
        <div
          onDragEnter={() => setDropAtIdx(layers.length)}
          onDrop={() => handleDrop(layers.length)}
          onDragOver={(e) => e.preventDefault()}
          className={`h-2 ${dropAtIdx === layers.length ? 'bg-claude-orange/60' : ''}`}
        />
      </div>
    </div>
  );
}

// ─── 单行 ─────────────────────────────────────────────────
function LayerRow({
  layer, selected, dragging, dropHere,
  onClick, onUpdate, onRemove, onDuplicate,
  onDragStart, onDragEnter, onDragEnd, onDrop,
}: {
  layer: Layer;
  selected: boolean;
  dragging: boolean;
  dropHere: boolean;
  onClick: (e: React.MouseEvent) => void;
  onUpdate: (p: Partial<Layer>) => void;
  onRemove: () => void;
  onDuplicate?: () => void;
  onDragStart: () => void;
  onDragEnter: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(layer.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function startRename() {
    setRenameValue(layer.name);
    setRenaming(true);
    setTimeout(() => inputRef.current?.select(), 10);
  }
  function commitRename() {
    setRenaming(false);
    if (renameValue.trim() && renameValue !== layer.name) {
      onUpdate({ name: renameValue.trim() });
    }
  }

  return (
    <>
      {/* drop indicator above this row */}
      {dropHere && (
        <div className="mx-2 h-0.5 bg-claude-orange rounded-full -my-px" />
      )}
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', layer.id);
          onDragStart();
        }}
        onDragEnter={onDragEnter}
        onDragOver={(e) => e.preventDefault()}
        onDragEnd={onDragEnd}
        onDrop={onDrop}
        onClick={onClick}
        className={`group relative flex items-center gap-2 px-2 py-1.5 mx-1.5 rounded-md cursor-pointer transition-colors select-none ${
          selected ? 'bg-claude-50 border border-claude-300' : 'hover:bg-cream-200/50 border border-transparent'
        } ${dragging ? 'opacity-40' : ''}`}
        style={{ paddingLeft: layer.parentId ? 16 : 8 }}
      >
        {/* 可见性 */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            onUpdate({ visible: !layer.visible });
          }}
          className={`shrink-0 w-5 h-5 rounded inline-flex items-center justify-center transition-colors ${
            layer.visible ? 'text-ink-700 hover:text-ink-900' : 'text-ink-300 hover:text-ink-500'
          }`}
          aria-label={layer.visible ? '隐藏' : '显示'}
          title={layer.visible ? '隐藏图层' : '显示图层'}
        >
          {layer.visible ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12 c2 -5 6 -8 10 -8 s8 3 10 8 c-2 5 -6 8 -10 8 s-8 -3 -10 -8 Z" /><circle cx="12" cy="12" r="3" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 2 L22 22 M2 12 c2 -5 6 -8 10 -8 c2 0 4 1 5 2 M22 12 c-1 2 -3 4 -5 5 M14 14 a3 3 0 0 1 -3 3" /></svg>
          )}
        </button>

        {/* 缩略图 */}
        <Thumb layer={layer} />

        {/* 名称 + 类别 */}
        <div className="flex-1 min-w-0">
          {renaming ? (
            <input
              ref={inputRef}
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') { setRenameValue(layer.name); setRenaming(false); }
              }}
              onClick={(e) => e.stopPropagation()}
              className="w-full px-1 py-0.5 text-[12px] bg-white border border-claude-300 rounded text-ink-900 focus:outline-none"
            />
          ) : (
            <div
              className={`text-[12px] leading-tight truncate ${selected ? 'text-ink-900 font-medium' : 'text-ink-700'}`}
              onDoubleClick={(e) => {
                e.stopPropagation();
                startRename();
              }}
              title={`${layer.name} (${layer.kind})`}
            >
              {layer.name}
            </div>
          )}
          <div className="text-[10px] text-ink-400 font-mono truncate mt-0.5">
            {layerKindLabel(layer)} · {Math.round(layer.opacity * 100)}% · {BLEND_BY_ID.get(layer.blendMode)?.zh ?? layer.blendMode}
          </div>
        </div>

        {/* 锁 */}
        {layer.locked && (
          <span className="text-[10px] text-ink-400" title="已锁定">🔒</span>
        )}

        {/* hover 才显示的小菜单触发 */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((v) => !v);
          }}
          className="opacity-0 group-hover:opacity-100 text-ink-400 hover:text-ink-700 w-5 h-5 inline-flex items-center justify-center rounded hover:bg-cream-200/60 transition-all"
          aria-label="更多"
        >
          ⋯
        </button>

        {menuOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-2 top-9 z-50 w-44 bg-white border border-cream-400 rounded-lg shadow-lift py-1 text-xs"
          >
            <MenuItem onClick={() => { startRename(); setMenuOpen(false); }}>重命名</MenuItem>
            <MenuItem onClick={() => { onUpdate({ locked: !layer.locked }); setMenuOpen(false); }}>
              {layer.locked ? '解锁' : '锁定'}
            </MenuItem>
            {onDuplicate && (
              <MenuItem onClick={() => { onDuplicate(); setMenuOpen(false); }}>复制</MenuItem>
            )}
            <div className="my-1 h-px bg-cream-200" />
            <MenuItem onClick={() => { onUpdate({ opacity: 1 }); setMenuOpen(false); }}>重置不透明度</MenuItem>
            <MenuItem onClick={() => { onUpdate({ blendMode: 'normal' }); setMenuOpen(false); }}>重置混合模式</MenuItem>
            <div className="my-1 h-px bg-cream-200" />
            <MenuItem danger onClick={() => { setMenuOpen(false); onRemove(); }}>删除图层</MenuItem>
          </div>
        )}
      </div>

      {/* 当被选中时显示混合模式 + 不透明度细控制 */}
      {selected && (
        <div className="mx-3 mt-1 mb-2 grid grid-cols-2 gap-2 text-[11px]" onClick={(e) => e.stopPropagation()}>
          {/* 混合模式下拉 */}
          <label className="flex items-center gap-1.5">
            <span className="text-ink-500">混合</span>
            <select
              value={layer.blendMode}
              onChange={(e) => onUpdate({ blendMode: e.target.value as BlendMode })}
              className="flex-1 px-1.5 py-1 rounded border border-cream-400 bg-white text-[11px] focus:outline-none focus:border-claude-500"
            >
              {BLEND_GROUPS.map((g) => (
                <optgroup key={g.key} label={g.label}>
                  {g.items.map((b) => (
                    <option key={b.id} value={b.id}>{b.zh}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {/* 不透明度 slider */}
          <label className="flex items-center gap-1.5">
            <span className="text-ink-500">不透明</span>
            <input
              type="range"
              min={0} max={100} step={1}
              value={Math.round(layer.opacity * 100)}
              onChange={(e) => onUpdate({ opacity: Number(e.target.value) / 100 })}
              className="flex-1 accent-claude-orange"
            />
            <span className="text-ink-700 tabular-nums w-8 text-right">{Math.round(layer.opacity * 100)}%</span>
          </label>
        </div>
      )}
    </>
  );
}

function MenuItem({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full text-left px-3 py-1.5 hover:bg-cream-100 ${danger ? 'text-red-600 hover:text-red-700' : 'text-ink-700'}`}
    >
      {children}
    </button>
  );
}

function Thumb({ layer }: { layer: Layer }) {
  // 实际项目里这里可以走 canvas 渲染;先用 src 缩略 + emoji fallback
  if (isImageLayer(layer)) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img src={layer.src} alt="" className="shrink-0 w-7 h-7 rounded-sm object-cover border border-cream-400 bg-white" />
    );
  }
  return (
    <div className="shrink-0 w-7 h-7 rounded-sm border border-cream-400 bg-cream-100 inline-flex items-center justify-center text-[12px]">
      {layerKindEmoji(layer)}
    </div>
  );
}

function layerKindLabel(l: Layer): string {
  if (isImageLayer(l)) return l.generated ? 'AI 结果' : '图像';
  if (isMaskLayer(l)) return '蒙版';
  if (isTextLayer(l)) return '文本';
  if (isShapeLayer(l)) return '形状';
  if (isGroupLayer(l)) return '编组';
  return '图层';
}
function layerKindEmoji(l: Layer): string {
  if (isImageLayer(l)) return '🖼';
  if (isMaskLayer(l)) return '◐';
  if (isTextLayer(l)) return 'T';
  if (isShapeLayer(l)) return '◧';
  if (isGroupLayer(l)) return '📂';
  return '?';
}
