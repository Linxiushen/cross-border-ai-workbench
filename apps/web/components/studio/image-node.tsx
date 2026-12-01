'use client';

/**
 * ImageNode —— Studio DAG 画布的自定义节点。
 *
 * 每个 node = 一个 AI 图像能力调用:
 *   - 输入(左 Handle):source 图(可以是上游 output,或自己上传)
 *   - 输出(右 Handle):生成结果 → 喂给下游
 *
 * 节点本体长这样:
 *   ┌─────────────────────────────────┐
 *   │ ⓘ 白底商品图          [商品]  ✕  │← 顶栏:类别 chip + 删除
 *   ├──┬──────────────────────────────┤
 *   ○  │ source: [thumb] ⬆            │  ○← Handles
 *      │ prompt: [textarea]            │
 *      │ count: [1..6]                 │
 *      │ ▶ 运行         ● done 1.2s   │
 *      │ outputs: [thumb][thumb]...    │
 *      └──────────────────────────────┘
 */

import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { FeatureCode } from '@linkfox/shared';
import type { NodeRuntime, NodeRuntimeStatus } from '@/lib/studio/dag-runtime';
import { VideoPreview } from '@/components/ui/video';

export interface ImageNodeData extends Record<string, unknown> {
  featureCode: FeatureCode;
  featureLabel: string;
  category: 'product' | 'model' | 'video' | 'creative';
  prompt: string;
  count: number;
  /** 自己上传的 source(没接上游时用) */
  ownSource?: { assetId: string; cdnUrl: string; mimeType: string; name: string };
  /** 运行时状态(由父组件维护) */
  runtime?: NodeRuntime;
  runDisabledReason?: string;
  /** 是否被父组件标记为"需要源"(由 featureMeta.acceptsSource 传入) */
  acceptsSource: boolean;
  /** 是否被某个 edge 作为 target(即有上游连入) */
  hasUpstream: boolean;
  // 回调
  onChange?: (patch: Partial<ImageNodeData>) => void;
  onRun?: () => void;
  onDelete?: () => void;
  onUploadClick?: () => void;
  onPreview?: (url: string) => void;
}

const CATEGORY_TONE: Record<ImageNodeData['category'], { dot: string; chip: string; chipLabel: string; surface: string }> = {
  product:  { dot: '#438b73', chip: 'bg-white/65 text-ink-700 border-white/70', chipLabel: '商品', surface: 'tone-mint' },
  model:    { dot: '#8a79b8', chip: 'bg-white/65 text-ink-700 border-white/70', chipLabel: '模特', surface: 'tone-lavender' },
  video:    { dot: '#ad9049', chip: 'bg-white/65 text-ink-700 border-white/70', chipLabel: '视频', surface: 'tone-butter' },
  creative: { dot: '#ba826c', chip: 'bg-white/65 text-ink-700 border-white/70', chipLabel: '创意', surface: 'tone-peach' },
};

const STATUS_META: Record<NodeRuntimeStatus, { bg: string; text: string; label: string; pulse?: boolean }> = {
  idle:     { bg: 'bg-cream-200', text: 'text-ink-500',     label: '空闲' },
  queued:   { bg: 'bg-blue-100',  text: 'text-blue-700',    label: '排队', pulse: true },
  running:  { bg: 'bg-claude-100',text: 'text-claude-700',  label: '生成中', pulse: true },
  done:     { bg: 'bg-emerald-100',text: 'text-emerald-700',label: '完成' },
  failed:   { bg: 'bg-red-100',   text: 'text-red-700',     label: '失败' },
};

export function ImageNode({ data, selected }: NodeProps) {
  const d = data as ImageNodeData;
  const tone = CATEGORY_TONE[d.category];
  const status: NodeRuntimeStatus = d.runtime?.status ?? 'idle';
  const sm = STATUS_META[status];
  const outputs = d.runtime?.outputs ?? [];
  const upstreamProvided = d.hasUpstream;
  const sourceUrl = upstreamProvided ? null : d.ownSource?.cdnUrl;
  const noSourceWarn = d.acceptsSource && !upstreamProvided && !d.ownSource;

  return (
    <div
      className={`material-card w-[280px] rounded-[22px] border transition-all duration-150
                  ${selected ? 'border-claude-500 ring-2 ring-claude-200' : 'border-cream-400 hover:border-claude-300'}`}
    >
      {/* 左:source handle */}
      <Handle
        type="target"
        position={Position.Left}
        className="!w-2.5 !h-2.5 !-left-[5px] !border-white"
        style={{ background: tone.dot }}
      />
      {/* 右:output handle */}
      <Handle
        type="source"
        position={Position.Right}
        className="!w-2.5 !h-2.5 !-right-[5px] !border-white"
        style={{ background: tone.dot }}
      />

      {/* 头部 */}
      <div className={`flex items-center justify-between rounded-t-[21px] px-4 py-3 ${tone.surface}`}>
        <div className="flex items-center gap-1.5 min-w-0">
          <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: tone.dot }} />
          <div className="font-medium text-[12px] text-ink-900 truncate">{d.featureLabel}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span className={`inline-flex items-center px-1.5 py-0.5 text-[9px] uppercase tracking-wider font-medium border rounded-full ${tone.chip}`}>
            {tone.chipLabel}
          </span>
          {d.onDelete && (
            <button
              onClick={(e) => { e.stopPropagation(); d.onDelete?.(); }}
              className="text-ink-300 hover:text-red-500 w-5 h-5 inline-flex items-center justify-center rounded hover:bg-red-50 transition-colors"
              aria-label="删除节点"
              title="删除"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* body */}
      <div className="space-y-3 p-4">
        {/* source slot */}
        {d.acceptsSource && (
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">原图</div>
            {upstreamProvided ? (
              <div className="flex items-center gap-2 p-2 rounded-md border border-dashed border-claude-300 bg-claude-50/40 text-[11px] text-claude-700">
                <span aria-hidden>⇐</span>
                <span>使用上游输出</span>
              </div>
            ) : sourceUrl ? (
              <div className="flex items-center gap-2 p-1.5 rounded-md border border-cream-400 bg-cream-50">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={sourceUrl} alt="" className="w-10 h-10 rounded object-cover bg-white shrink-0" />
                <div className="min-w-0 flex-1 text-[10px] text-ink-600 truncate">{d.ownSource?.name ?? '已上传'}</div>
                <button
                  onClick={(e) => { e.stopPropagation(); d.onChange?.({ ownSource: undefined }); }}
                  className="text-ink-400 hover:text-red-500 text-[10px] shrink-0"
                  aria-label="移除"
                >
                  ✕
                </button>
              </div>
            ) : (
              <button
                onClick={(e) => { e.stopPropagation(); d.onUploadClick?.(); }}
                className={`w-full h-12 rounded-md border border-dashed text-[11px] inline-flex items-center justify-center gap-1.5 transition-colors
                            ${noSourceWarn
                              ? 'border-red-300 text-red-500 hover:border-red-500 bg-red-50/30'
                              : 'border-cream-400 text-ink-500 hover:border-claude-300 hover:text-claude-600 bg-cream-50/40'
                            }`}
              >
                <span aria-hidden>＋</span>
                {noSourceWarn ? '需要上传或连接上游' : '上传原图(或连接上游)'}
              </button>
            )}
          </div>
        )}

        {/* prompt */}
        <div>
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">Prompt</div>
          <textarea
            value={d.prompt}
            onChange={(e) => d.onChange?.({ prompt: e.target.value })}
            onClick={(e) => e.stopPropagation()}
            rows={2}
            placeholder="例如:北欧客厅,午后阳光..."
            className="material-inset w-full px-3 py-2 text-xs border border-transparent rounded-xl
                       focus:outline-none focus:border-claude-500 focus:bg-white
                       placeholder-ink-400 transition-all resize-none nodrag"
          />
        </div>

        {/* count */}
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-ink-500">出图</span>
          <div className="flex items-center gap-1 nodrag" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => d.onChange?.({ count: Math.max(1, d.count - 1) })}
              className="w-5 h-5 rounded border border-cream-400 bg-white text-ink-600 hover:border-ink-300 text-[10px] inline-flex items-center justify-center"
            >−</button>
            <span className="text-[11px] tabular-nums w-5 text-center text-ink-800 font-medium">{d.count}</span>
            <button
              onClick={() => d.onChange?.({ count: Math.min(6, d.count + 1) })}
              className="w-5 h-5 rounded border border-cream-400 bg-white text-ink-600 hover:border-ink-300 text-[10px] inline-flex items-center justify-center"
            >+</button>
          </div>
        </div>

        {/* 运行按钮 + 状态 */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-cream-400/50">
          <button
            onClick={(e) => { e.stopPropagation(); d.onRun?.(); }}
            disabled={!!d.runDisabledReason || status === 'queued' || status === 'running'}
            title={d.runDisabledReason}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-medium text-cream-50
                       bg-ink-900 hover:bg-ink-800 disabled:bg-ink-300 disabled:cursor-not-allowed
                       transition-colors nodrag"
          >
            {status === 'running' || status === 'queued' ? (
              <>
                <Spinner /> 生成中
              </>
            ) : (
              <>
                <PlayIcon /> 运行
              </>
            )}
          </button>
          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] ${sm.bg} ${sm.text}`}>
            <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${sm.text.replace('text-', 'bg-')} ${sm.pulse ? 'animate-pulse' : ''}`} />
            {sm.label}
          </span>
        </div>

        {/* 错误信息 */}
        {status === 'failed' && d.runtime?.error && (
          <div className="text-[10px] text-red-600 bg-red-50 border border-red-200 rounded px-2 py-1 leading-snug">
            {d.runtime.error}
          </div>
        )}

        {/* 输出缩略 */}
        {outputs.length > 0 && (
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">
              输出 <span className="text-ink-400 normal-case ml-1 tabular-nums">{outputs.length}</span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {outputs.slice(0, 6).map((o) => (
                <button
                  key={o.id}
                  onClick={(e) => { e.stopPropagation(); d.onPreview?.(o.url); }}
                  className="aspect-square rounded overflow-hidden bg-cream-100 border border-cream-300 hover:border-claude-300 transition-colors nodrag"
                  title="点击查看大图"
                >
                  {o.mimeType.startsWith('video/') ? (
                    <VideoPreview src={o.url} className="w-full h-full object-cover" />
                  ) : (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={o.url} alt="" className="w-full h-full object-cover" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── 小图标 ───────────────────────────────────────────────
function PlayIcon() {
  return (
    <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <polygon points="5 3 21 12 5 21" />
    </svg>
  );
}
function Spinner() {
  return (
    <svg className="animate-spin" width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
