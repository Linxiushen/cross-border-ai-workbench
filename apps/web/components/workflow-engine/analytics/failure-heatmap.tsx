'use client';

import { useMemo } from 'react';
import type { WfFailureHeatmap } from '@/lib/api-ext';
import { cn } from '@/lib/cn';

/**
 * Failure heatmap (node × time bucket). Each cell shows count of failed step runs;
 * darker = hotter (claude-orange ramp). Used to spot regressions concentrated on
 * a specific node, or sweeping bad windows that hit many nodes.
 */
export function FailureHeatmap({ data }: { data: WfFailureHeatmap | null }) {
  const { matrix, maxCount } = useMemo(() => {
    if (!data) return { matrix: [], maxCount: 0 };
    const rows: Array<{ nodeId: string; cells: Array<{ bucket: string; count: number }> }> = [];
    let maxC = 0;
    const cellMap = new Map<string, number>();
    for (const c of data.cells) {
      cellMap.set(`${c.nodeId}__${c.bucket}`, c.count);
      if (c.count > maxC) maxC = c.count;
    }
    for (const nodeId of data.nodes) {
      const cells = data.buckets.map((b) => ({ bucket: b, count: cellMap.get(`${nodeId}__${b}`) ?? 0 }));
      rows.push({ nodeId, cells });
    }
    return { matrix: rows, maxCount: maxC };
  }, [data]);

  if (!data || data.nodes.length === 0 || data.cells.length === 0) {
    return (
      <div className="rounded-xl border border-ink-100 bg-white p-4">
        <h3 className="text-sm font-semibold text-ink-900">失败热力图</h3>
        <div className="text-sm text-emerald-600 mt-3 py-6 text-center">所选窗口内无失败 ✓</div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-ink-100 bg-white p-4 overflow-x-auto">
      <h3 className="text-sm font-semibold text-ink-900">失败热力图</h3>
      <p className="text-xs text-ink-500 mt-0.5">
        每格 = 该节点在该时段失败次数;颜色越深说明集中度越高 (max={maxCount})
      </p>
      <div className="mt-3" style={{ minWidth: Math.max(480, 80 + data.buckets.length * 22) }}>
        <div className="flex">
          <div className="w-32 shrink-0" />
          <div className="flex">
            {data.buckets.map((b) => (
              <div
                key={b}
                className="w-5 mr-0.5 text-[9px] text-ink-400 text-center font-mono"
                title={b}
              >
                {fmtBucket(b, data.sizeSec)}
              </div>
            ))}
          </div>
        </div>
        {matrix.map((row) => (
          <div key={row.nodeId} className="flex items-center mt-0.5">
            <div className="w-32 shrink-0 pr-2 text-[11px] font-mono text-ink-600 truncate" title={row.nodeId}>
              {row.nodeId}
            </div>
            <div className="flex">
              {row.cells.map((c) => (
                <div
                  key={c.bucket}
                  className={cn('w-5 h-5 mr-0.5 rounded-sm border', cellTone(c.count, maxCount))}
                  title={`${row.nodeId} · ${c.bucket}: ${c.count} 次失败`}
                />
              ))}
            </div>
          </div>
        ))}
        <div className="mt-3 flex items-center gap-2 text-[11px] text-ink-500">
          <span>少</span>
          <div className="flex">
            {[0.1, 0.25, 0.5, 0.75, 1].map((p) => (
              <div
                key={p}
                className={cn('w-4 h-4 mr-0.5 rounded-sm border', cellTone(Math.ceil(maxCount * p), maxCount))}
              />
            ))}
          </div>
          <span>多 (最多 {maxCount} 次)</span>
        </div>
      </div>
    </div>
  );
}

function cellTone(count: number, max: number): string {
  if (count === 0) return 'bg-cream-50 border-cream-100';
  const ratio = max > 0 ? count / max : 0;
  if (ratio >= 0.85) return 'bg-red-600 border-red-700';
  if (ratio >= 0.6) return 'bg-claude-orange/90 border-claude-orange';
  if (ratio >= 0.35) return 'bg-claude-orange/60 border-claude-orange/70';
  if (ratio >= 0.15) return 'bg-amber-300 border-amber-400';
  return 'bg-amber-100 border-amber-200';
}

function fmtBucket(iso: string, sizeSec: number): string {
  const d = new Date(iso);
  if (sizeSec <= 3600) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sizeSec <= 6 * 3600) return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.getUTCHours()}h`;
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}
