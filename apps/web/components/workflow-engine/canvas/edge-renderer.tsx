'use client';

/**
 * Custom edge renderer:
 *   - 普通边为浅灰色, animated stroke 表示数据流向
 *   - 带 `when` 守卫的边变成实线橙色, 中点显示一个小标签 "⊳ when"
 *   - 选中态加粗 + ringClaude
 */

import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react';

export interface RFEdgeData extends Record<string, unknown> {
  when?: string;
}

export function ConditionalEdge(props: EdgeProps) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, data } = props;
  const when = (data as RFEdgeData | undefined)?.when?.trim();
  const guarded = Boolean(when);
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 12,
  });
  const stroke = guarded ? 'var(--chart-2)' : selected ? 'rgb(var(--fg))' : 'rgb(var(--fg-muted))';
  const strokeWidth = selected ? 2 : 1.5;
  const dash = guarded ? undefined : '4 6';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke,
          strokeWidth,
          strokeDasharray: dash,
          transition: 'stroke 200ms',
        }}
      />
      {guarded && (
        <EdgeLabelRenderer>
          <div
            className="pointer-events-auto rounded-full bg-claude-50 border border-claude-200 text-claude-700 text-[10px] font-mono px-2 py-0.5 shadow-soft"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
            title={when}
          >⊳ when</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const EDGE_TYPES = { conditional: ConditionalEdge };
