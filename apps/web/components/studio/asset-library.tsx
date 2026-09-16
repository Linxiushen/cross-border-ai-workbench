'use client';

/**
 * Asset Library —— 工作区里的"图片仓库"。
 *
 * 包含本次会话上传过的原图 + 历史 job 生成的输出 + 系统预置素材。
 * 用法:
 *   - 搜索 / 标签筛选 / 来源筛选
 *   - 缩略图网格展示
 *   - 拖到画布:作为图层添加
 *   - 点击右键菜单:作为新原图 / 删除 / 重命名
 *
 * 这里只做 UI 与状态管理;实际存储 / 上传走 props 注入,避免和具体后端耦合。
 */

import { useMemo, useState } from 'react';
import type { Asset } from '@/lib/studio/types';
import { VideoPreview } from '@/components/ui/video';

interface Props {
  assets: Asset[];
  onPick?: (a: Asset) => void;
  onUseAsSource?: (a: Asset) => void;
  onDelete?: (a: Asset) => void;
  onRename?: (a: Asset, name: string) => void;
  /** 给上传按钮的回调(实际上传由父组件做) */
  onUploadClick?: () => void;
}

type Filter = 'all' | 'upload' | 'generated' | 'preset';

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'upload', label: '上传' },
  { key: 'generated', label: '生成' },
  { key: 'preset', label: '预置' },
];

export function AssetLibrary({ assets, onPick, onUseAsSource, onDelete, onRename, onUploadClick }: Props) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    return assets.filter((a) => {
      if (filter !== 'all' && a.origin !== filter) return false;
      if (!qq) return true;
      return a.name.toLowerCase().includes(qq) || (a.tags ?? []).some((t) => t.toLowerCase().includes(qq));
    });
  }, [assets, q, filter]);

  return (
    <div className="flex flex-col h-full">
      {/* 顶 */}
      <div className="px-3 py-2 border-b border-cream-400/60 space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
            资产库 <span className="text-ink-400 normal-case ml-1 tabular-nums">{filtered.length}/{assets.length}</span>
          </div>
          {onUploadClick && (
            <button
              onClick={onUploadClick}
              className="px-2 py-0.5 text-[10px] rounded border border-cream-400 bg-white text-ink-700 hover:border-claude-300 hover:text-claude-orange transition-colors inline-flex items-center gap-1"
            >
              <span aria-hidden>＋</span> 上传
            </button>
          )}
        </div>

        <div className="relative">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索资产..."
            className="w-full pl-6 pr-2 py-1 text-[11px] bg-white border border-cream-300 rounded-md focus:outline-none focus:border-claude-500 focus:shadow-ringClaude transition-all"
          />
          <svg
            width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden
            className="absolute left-1.5 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none"
          >
            <circle cx="11" cy="11" r="7" />
            <line x1="16.5" y1="16.5" x2="21" y2="21" />
          </svg>
        </div>

        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`px-2 py-0.5 text-[10px] rounded-full transition-all ${
                filter === f.key
                  ? 'bg-claude-orange text-white shadow-soft'
                  : 'bg-white border border-cream-400 text-ink-600 hover:border-ink-300 hover:text-ink-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* 网格 */}
      <div className="flex-1 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <div className="text-3xl mb-2 opacity-50">📦</div>
            <div className="text-xs text-ink-500">
              {q || filter !== 'all' ? '没找到匹配的资产' : '资产库还空着'}
            </div>
            <div className="text-[10px] text-ink-400 mt-1">上传一张图或先生成一次</div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            {filtered.map((a) => (
              <AssetCard
                key={a.id}
                a={a}
                renaming={renameTarget === a.id}
                renameValue={renameValue}
                onRenameStart={() => { setRenameTarget(a.id); setRenameValue(a.name); }}
                onRenameValue={setRenameValue}
                onRenameCommit={() => {
                  if (renameValue.trim() && onRename) onRename(a, renameValue.trim());
                  setRenameTarget(null);
                }}
                onRenameCancel={() => setRenameTarget(null)}
                onPick={onPick ? () => onPick(a) : undefined}
                onUseAsSource={onUseAsSource ? () => onUseAsSource(a) : undefined}
                onDelete={onDelete ? () => onDelete(a) : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AssetCard({
  a,
  renaming, renameValue, onRenameStart, onRenameValue, onRenameCommit, onRenameCancel,
  onPick, onUseAsSource, onDelete,
}: {
  a: Asset;
  renaming: boolean;
  renameValue: string;
  onRenameStart: () => void;
  onRenameValue: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onPick?: () => void;
  onUseAsSource?: () => void;
  onDelete?: () => void;
}) {
  const [menu, setMenu] = useState(false);
  return (
    <div
      className="group relative rounded-md overflow-hidden border border-cream-400 bg-cream-100 hover:border-claude-300 hover:shadow-soft transition-all cursor-pointer"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', a.cdnUrl);
        e.dataTransfer.setData('application/x-neptune-asset', a.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={onPick}
    >
      <div className="aspect-square">
        {a.mimeType.startsWith('video/') ? (
          <VideoPreview src={a.cdnUrl} className="w-full h-full object-cover" />
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={a.thumbUrl ?? a.cdnUrl} alt={a.name} className="w-full h-full object-cover" />
        )}
      </div>
      {/* 角标:来源 */}
      <span
        className={`absolute top-1 left-1 px-1 py-px text-[9px] rounded font-medium uppercase tracking-wider ${
          a.origin === 'upload'
            ? 'bg-ink-900/80 text-cream-50'
            : a.origin === 'generated'
              ? 'bg-claude-orange text-white'
              : 'bg-emerald-500 text-white'
        }`}
      >
        {a.origin === 'upload' ? '原' : a.origin === 'generated' ? 'AI' : '预'}
      </span>
      {/* 三点 */}
      <button
        onClick={(e) => { e.stopPropagation(); setMenu((v) => !v); }}
        className="absolute top-1 right-1 w-5 h-5 rounded bg-white/85 text-ink-700 opacity-0 group-hover:opacity-100 inline-flex items-center justify-center text-[11px] leading-none shadow-soft hover:bg-white transition-all"
        aria-label="更多"
      >
        ⋯
      </button>
      {menu && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-7 right-1 z-20 w-32 bg-white border border-cream-400 rounded-lg shadow-lift py-1 text-[11px]"
        >
          {onUseAsSource && (
            <button onClick={() => { onUseAsSource(); setMenu(false); }} className="w-full text-left px-2 py-1 hover:bg-cream-100 text-ink-700">
              用作原图
            </button>
          )}
          <button onClick={() => { onRenameStart(); setMenu(false); }} className="w-full text-left px-2 py-1 hover:bg-cream-100 text-ink-700">
            重命名
          </button>
          <a href={a.cdnUrl} download={a.name} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="block px-2 py-1 hover:bg-cream-100 text-ink-700">
            下载
          </a>
          {onDelete && (
            <button onClick={() => { onDelete(); setMenu(false); }} className="w-full text-left px-2 py-1 hover:bg-red-50 text-red-600">
              删除
            </button>
          )}
        </div>
      )}

      {/* 名称 + 重命名 */}
      <div className="px-1.5 py-1 bg-white/95 backdrop-blur text-[10px]">
        {renaming ? (
          <input
            value={renameValue}
            onChange={(e) => onRenameValue(e.target.value)}
            onBlur={onRenameCommit}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onRenameCommit();
              if (e.key === 'Escape') onRenameCancel();
            }}
            autoFocus
            className="w-full px-1 py-0.5 text-[10px] bg-cream-50 border border-claude-300 rounded focus:outline-none"
          />
        ) : (
          <div className="text-ink-700 truncate" title={a.name}>{a.name}</div>
        )}
      </div>
    </div>
  );
}

// 占位 / 演示用预置资产(空状态可视化)
export const SAMPLE_PRESET_ASSETS: Asset[] = [];
