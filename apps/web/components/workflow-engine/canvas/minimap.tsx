'use client';

/**
 * CanvasMinimap —— 包一层 @xyflow MiniMap, 套上 cream/ink 配色.
 *
 * 把节点的实际配色映射进去, 便于一眼看出选中节点 / 出错节点 / 类别分布.
 */

import { MiniMap, type MiniMapNodeProps } from '@xyflow/react';
import type { RFNodeData } from './node-renderer';
import { paletteColorOf } from '../palette/palette-categories';

interface Props {
  /** nodeId → 校验状态(用于在 minimap 上标红/标橙) */
  issueMap?: Record<string, { hasError?: boolean; hasWarn?: boolean }>;
  /** nodeId → 当前运行状态 */
  runStatus?: Record<string, string>;
  className?: string;
}

function nodeColor(n: { id: string; data?: RFNodeData }, issueMap?: Props['issueMap'], runStatus?: Props['runStatus']): string {
  const issue = issueMap?.[n.id];
  if (issue?.hasError) return '#dc2626';
  if (issue?.hasWarn) return '#d97706';
  const st = runStatus?.[n.id];
  if (st === 'running') return '#2563eb';
  if (st === 'failed') return '#dc2626';
  if (st === 'succeeded') return '#059669';
  const def = n.data?.def;
  if (def) return def.colorOverride || paletteColorOf(def.type);
  return 'rgb(var(--fg-muted))';
}

function NodeShape({ x, y, width, height, color }: MiniMapNodeProps) {
  return (
    <rect x={x} y={y} width={width} height={height} rx={4} ry={4} fill={color} fillOpacity={0.85} />
  );
}

export function CanvasMinimap({ issueMap, runStatus, className }: Props) {
  return (
    <MiniMap
      nodeColor={(n) => nodeColor(n as unknown as { id: string; data?: RFNodeData }, issueMap, runStatus)}
      nodeComponent={NodeShape as unknown as React.ComponentType<MiniMapNodeProps>}
      pannable
      zoomable
      position="bottom-right"
      maskColor="var(--canvas-mask)"
      className={'!bg-cream-50 !border !border-cream-400 !rounded-md ' + (className ?? '')}
      style={{ width: 200, height: 130 }}
    />
  );
}
