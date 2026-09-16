'use client';

/**
 * Variant Grid —— 一次生成多张时,把每张做成可比较的卡片。
 *
 * 每个 variant 卡片:
 *   - 点击放大 / 用作图层(转 layer)
 *   - 收藏 ★ / 取消
 *   - 下载
 *   - 当源图(应用到下一次生成)
 *   - 标记"最佳"
 *
 * 多选模式:Shift / Cmd 多选用于批量"收藏" / "用作源图"
 */

import { useState } from 'react';
import { VideoPreview, VideoPlayer } from '@/components/ui/video';

export interface Variant {
  id: string;
  url: string;
  mimeType: string;
  /** 在哪个 job 里产生 */
  jobId?: string;
  /** 用户标记 */
  favorited?: boolean;
  best?: boolean;
}

interface Props {
  variants: Variant[];
  onUseAsLayer?: (v: Variant) => void;
  onUseAsSource?: (v: Variant) => void;
  onFavorite?: (v: Variant) => void;
  onDownload?: (v: Variant) => void;
  onMarkBest?: (v: Variant) => void;
  onDelete?: (v: Variant) => void;
}

export function VariantGrid({ variants, onUseAsLayer, onUseAsSource, onFavorite, onDownload, onMarkBest, onDelete }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [zoomed, setZoomed] = useState<Variant | null>(null);

  function toggle(id: string, additive: boolean) {
    setSelected((prev) => {
      const next = additive ? new Set(prev) : new Set<string>();
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  if (variants.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <div className="text-3xl mb-2 opacity-50">🎨</div>
        <div className="text-xs text-ink-500">还没有变体</div>
        <div className="text-[10px] text-ink-400 mt-1">点「生成 N 张」开始,默认会产出多个版本</div>
      </div>
    );
  }

  const cols = variants.length === 1 ? 1 : variants.length <= 4 ? 2 : 3;

  return (
    <>
      <div className="px-3 py-2 border-b border-cream-400/60 flex items-center justify-between">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
          变体 <span className="text-ink-400 normal-case ml-1 tabular-nums">{variants.length}</span>
        </div>
        {selected.size > 0 && (
          <div className="text-[10px] text-claude-orange tabular-nums">{selected.size} 选中</div>
        )}
      </div>

      <div
        className="p-2 grid gap-2"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {variants.map((v) => (
          <VariantCard
            key={v.id}
            v={v}
            selected={selected.has(v.id)}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) {
                toggle(v.id, true);
              } else {
                setZoomed(v);
              }
            }}
            onUseAsLayer={onUseAsLayer ? () => onUseAsLayer(v) : undefined}
            onUseAsSource={onUseAsSource ? () => onUseAsSource(v) : undefined}
            onFavorite={onFavorite ? () => onFavorite(v) : undefined}
            onDownload={onDownload ? () => onDownload(v) : undefined}
            onMarkBest={onMarkBest ? () => onMarkBest(v) : undefined}
            onDelete={onDelete ? () => onDelete(v) : undefined}
          />
        ))}
      </div>

      {zoomed && <ZoomedOverlay v={zoomed} onClose={() => setZoomed(null)} />}
    </>
  );
}

function VariantCard({
  v, selected,
  onClick, onUseAsLayer, onUseAsSource, onFavorite, onDownload, onMarkBest, onDelete,
}: {
  v: Variant; selected: boolean;
  onClick: (e: React.MouseEvent) => void;
  onUseAsLayer?: () => void; onUseAsSource?: () => void; onFavorite?: () => void;
  onDownload?: () => void; onMarkBest?: () => void; onDelete?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={`group relative rounded-lg overflow-hidden border bg-white cursor-pointer transition-all duration-150
                  ${selected ? 'border-claude-orange ring-2 ring-claude-orange/20' : 'border-cream-400 hover:border-claude-300 hover:shadow-lift hover:-translate-y-[1px]'}`}
    >
      {/* 标记 */}
      <div className="absolute top-1.5 left-1.5 z-10 flex gap-1">
        {v.best && <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-claude-orange text-white shadow-soft">⭐ BEST</span>}
        {v.favorited && !v.best && <span className="text-[14px] leading-none text-claude-orange drop-shadow" aria-label="收藏">♥</span>}
      </div>

      <div className="aspect-square bg-cream-100">
        {v.mimeType.startsWith('video/') ? (
          <VideoPreview src={v.url} className="w-full h-full object-cover" />
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={v.url} alt="" className="w-full h-full object-cover" />
        )}
      </div>

      {/* hover 浮层(操作) */}
      <div className="absolute inset-x-0 bottom-0 p-1.5 bg-gradient-to-t from-ink-900/85 via-ink-900/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <div className="flex items-center gap-0.5">
            {onFavorite && <ActionBtn onClick={onFavorite} title="收藏">♥</ActionBtn>}
            {onMarkBest && <ActionBtn onClick={onMarkBest} title="标记 Best">⭐</ActionBtn>}
            {onDownload && <ActionBtn onClick={onDownload} title="下载">⇩</ActionBtn>}
            {onDelete && <ActionBtn onClick={onDelete} title="删除" danger>✕</ActionBtn>}
          </div>
          <div className="flex items-center gap-0.5">
            {onUseAsSource && <ActionBtn onClick={onUseAsSource} title="作为下一次生成的原图">→ 原图</ActionBtn>}
            {onUseAsLayer && <ActionBtn onClick={onUseAsLayer} title="把这张加入画布作为一个图层">+ 图层</ActionBtn>}
          </div>
        </div>
      </div>
    </div>
  );
}

function ActionBtn({ onClick, title, children, danger }: { onClick: () => void; title: string; children: React.ReactNode; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      title={title}
      className={`px-1.5 py-0.5 rounded transition-colors backdrop-blur-sm
                  ${danger ? 'bg-red-500/80 hover:bg-red-500 text-white' : 'bg-white/15 hover:bg-white/30 text-cream-50'}`}
    >
      {children}
    </button>
  );
}

function ZoomedOverlay({ v, onClose }: { v: Variant; onClose: () => void }) {
  return (
    <div
      role="dialog"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-ink-900/85 backdrop-blur-sm flex items-center justify-center p-6 cursor-zoom-out"
    >
      <div className="relative max-w-[90vw] max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        {v.mimeType.startsWith('video/') ? (
          <VideoPlayer src={v.url} className="max-w-[90vw] max-h-[90vh] rounded-lg shadow-lift" />
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={v.url} alt="" className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow-lift" />
        )}
        <button
          onClick={onClose}
          aria-label="关闭"
          className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-ink-900 shadow-lift inline-flex items-center justify-center hover:bg-cream-100"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
