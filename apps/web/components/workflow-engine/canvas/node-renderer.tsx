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
    : selected ? '#CC785C' : 'transparent';
  const cat = PALETTE_CATEGORIES[paletteCategoryOf(d.def.type)];

  return (
    <div
      className="rounded-lg border-2 bg-white px-3 py-2 min-w-[170px] max-w-[220px] shadow-soft"
      style={{
        borderColor: color,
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

      <div className="text-sm font-medium text-ink-900 leading-tight mt-0.5 truncate">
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
      className="rounded-md px-2.5 py-2 min-w-[160px] max-w-[260px] border border-amber-300"
      style={{
        background: d.def.colorOverride || '#fef9c3',
        boxShadow: selected ? '0 0 0 3px rgba(204,120,92,.25)' : '0 1px 2px rgba(60,50,40,.06)',
      }}
    >
      <div className="text-[9px] uppercase tracking-wider font-mono text-amber-700 mb-0.5">便签</div>
      <div className="text-[12px] text-ink-700 whitespace-pre-wrap leading-snug">{text}</div>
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
