'use client';

/**
 * Custom node renderers for @xyflow/react. Two kinds:
 *   - EngineNode: 普通可执行节点(分类色 + 状态徽章 + handle)
 *   - StickyNode: 黄色便签, 不参与执行
 *
 * 设计:
 *   - 节点边框 = 分类色(可被 node.colorOverride 覆盖)
 *   - 选中时光晕 = ringClaude
 *   - 运行时 ring/badge 来自 STEP_STATUS map
 *   - 校验问题计数显示在右上角
 */

import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { CanvasNode } from '@/lib/workflow-engine/canvas-store';
import { STEP_STATUS } from '@/lib/workflow-engine-meta';
import { paletteCategoryOf, paletteColorOf, paletteLabelOf, STICKY_TYPE } from '../palette/palette-categories';
import { PALETTE_CATEGORIES, CATEGORY_GLYPH } from '../palette/palette-categories';

export interface RFNodeData extends Record<string, unknown> {
  def: CanvasNode;
  schema?: Record<string, { type?: string; required?: boolean }>;
  status?: string;
  issue?: { errors?: string[]; warnings?: string[]; missing?: string[] };
}

export function EngineNode({ data, selected }: NodeProps) {
  const d = data as RFNodeData;
  const baseColor = paletteColorOf(d.def.type);
  const color = d.def.colorOverride || baseColor;
  const filled = Object.values(d.def.params ?? {}).filter((v) => v !== '' && v != null && !(Array.isArray(v) && v.length === 0)).length;
  const st = d.status ? STEP_STATUS[d.status] : undefined;
  const errCount = (d.issue?.errors?.length ?? 0) + (d.issue?.missing?.length ?? 0);
  const warnCount = d.issue?.warnings?.length ?? 0;
  const ring = st ? st.ring
    : errCount > 0 ? '#dc2626'
    : warnCount > 0 ? '#d97706'
    : selected ? '#0F8F6F' : 'transparent';
  const cat = PALETTE_CATEGORIES[paletteCategoryOf(d.def.type)];

  return (
    <div
      className={`material-card min-w-[190px] max-w-[240px] rounded-[20px] border px-4 py-3 ${cat.key === 'agentic' || cat.key === 'llm' ? 'tone-lavender' : cat.key === 'control' ? 'tone-butter' : cat.key === 'data' ? 'tone-mint' : 'tone-peach'}`}
      style={{
        borderColor: selected ? color : 'rgba(255,255,255,.85)',
        boxShadow: ring !== 'transparent' ? `0 0 0 3px ${ring}33, 0 1px 2px rgba(60,50,40,.06)` : undefined,
      }}
    >
      <Handle
        type="target" position={Position.Left}
        className="!w-2.5 !h-2.5 !border !border-white !shadow"
        style={{ background: color }}
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[10px] leading-none" style={{ color }}>{CATEGORY_GLYPH[cat.key]}</span>
          <span
            className="text-[9px] uppercase tracking-wider font-mono truncate"
            style={{ color }}
            title={d.def.type}
          >{d.def.type}</span>
        </div>
        {st && (
          <span className={`text-[9px] px-1 rounded ${st.badge}`}>{st.label}</span>
        )}
        {!st && errCount > 0 && (
          <span title="校验错误" className="text-[9px] px-1 rounded bg-red-100 text-red-700">✕ {errCount}</span>
        )}
        {!st && errCount === 0 && warnCount > 0 && (
          <span title="校验警告" className="text-[9px] px-1 rounded bg-amber-100 text-amber-700">⚠ {warnCount}</span>
        )}
      </div>

      <div className="mt-2 truncate text-sm font-semibold leading-tight text-ink-900">
        {d.def.label || paletteLabelOf(d.def.type)}
      </div>

      <div className="text-[10px] mt-1 text-ink-400 flex items-center gap-2">
        <span>{filled} 参数</span>
        {(d.def.retries ?? 0) > 0 && <span>重试 {d.def.retries}</span>}
        {(d.def.timeoutSec ?? 60) !== 60 && <span>{d.def.timeoutSec}s</span>}
      </div>

      <Handle
        type="source" position={Position.Right}
        className="!w-2.5 !h-2.5 !border !border-white !shadow"
        style={{ background: color }}
      />
    </div>
  );
}

export function StickyNode({ data, selected }: NodeProps) {
  const d = data as RFNodeData;
  const text = d.def.stickyText ?? d.def.label ?? '在这里写注释…';
  return (
    <div
      className="min-w-[180px] max-w-[260px] rounded-[20px] border border-white/70 px-4 py-3"
      style={{
        background: d.def.colorOverride || '#f5edc8',
        color: '#3c332b',
        boxShadow: selected ? '0 0 0 3px rgba(15,143,111,.22)' : '0 1px 2px rgba(16,24,40,.06)',
      }}
    >
      <div className="text-[9px] uppercase tracking-wider font-mono text-[#835d24] mb-0.5">便签</div>
      <div className="text-[12px] whitespace-pre-wrap leading-snug">{text}</div>
    </div>
  );
}

export const NODE_TYPES = { engine: EngineNode, sticky: StickyNode };

/** 把 store 里的 CanvasNode 映射成 react-flow 内部节点 */
export function toReactFlowNode(
  n: CanvasNode,
  schema: Record<string, { type?: string; required?: boolean }> | undefined,
  status: string | undefined,
  issue: { errors?: string[]; warnings?: string[]; missing?: string[] } | undefined,
  selected: boolean,
): import('@xyflow/react').Node<RFNodeData> {
  return {
    id: n.id,
    type: n.type === STICKY_TYPE ? 'sticky' : 'engine',
    position: n.position ?? { x: 0, y: 0 },
    selected,
    data: { def: n, schema, status, issue },
  } as import('@xyflow/react').Node<RFNodeData>;
}
