'use client';

import React, { useMemo } from 'react';
import { STEP_STATUS } from '@/lib/workflow-engine-meta';

/**
 * StepTimeline — Reusable left-rail timeline for a workflow run.
 *
 * Renders each step as a vertical card with:
 *  - status pip (color from STEP_STATUS)
 *  - nodeId (mono) + nodeType (subtle)
 *  - duration (ms / s) + relative start time
 *  - attempt # if > 1
 *  - error preview if failed
 *
 * Clicking a step highlights it and bubbles up via onSelect.
 *
 * Used by /workflow-engine/runs/[id]/page.tsx but also intended for any
 * future debugger surface (e.g. embedded run inspector in the builder).
 *
 * Visual language: cream/ink tokens, claude-orange for the active highlight,
 * matches the rest of the app. No external chart deps — pure flexbox + SVG bar.
 */

export interface TimelineStep {
  id: string;
  order?: number;
  nodeId: string;
  nodeType: string;
  status: string;
  attempt: number;
  startedAt: string | Date | null;
  finishedAt: string | Date | null;
  durationMs: number | null;
  errorMessage: string | null;
}

export interface StepTimelineProps {
  steps: TimelineStep[];
  activeStepId?: string | null;
  onSelect: (stepId: string) => void;
  /** When true, render a tiny gantt-style bar showing relative time within the run. */
  showGantt?: boolean;
  /** Optional className for the outer wrapper. */
  className?: string;
}

function statusMeta(status: string) {
  return (
    STEP_STATUS[status] ?? {
      ring: '#cbd5e1',
      badge: 'bg-cream-100 text-ink-500',
      label: status,
    }
  );
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  return `${min}m ${sec}s`;
}

function fmtRelTime(d: string | Date | null, anchor: number | null): string {
  if (!d || anchor == null) return '';
  const t = typeof d === 'string' ? new Date(d).getTime() : d.getTime();
  const delta = t - anchor;
  if (delta < 0) return '0s';
  if (delta < 1000) return `+${delta}ms`;
  return `+${(delta / 1000).toFixed(1)}s`;
}

export function StepTimeline({
  steps,
  activeStepId,
  onSelect,
  showGantt = true,
  className,
}: StepTimelineProps) {
  // Compute the run's time window for the gantt bar (min started → max finished).
  const window = useMemo(() => {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const s of steps) {
      const a = s.startedAt
        ? typeof s.startedAt === 'string'
          ? new Date(s.startedAt).getTime()
          : s.startedAt.getTime()
        : null;
      const b = s.finishedAt
        ? typeof s.finishedAt === 'string'
          ? new Date(s.finishedAt).getTime()
          : s.finishedAt.getTime()
        : null;
      if (a != null && a < min) min = a;
      if (b != null && b > max) max = b;
      if (a != null && a > max) max = a;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max === min) {
      return { min: null, max: null, span: 0 };
    }
    return { min, max, span: max - min };
  }, [steps]);

  if (!steps || steps.length === 0) {
    return (
      <div
        className={`text-sm text-ink-400 p-4 border border-cream-400 rounded-lg ${
          className ?? ''
        }`}
      >
        尚无步骤
      </div>
    );
  }

  return (
    <div className={`relative ${className ?? ''}`}>
      {/* vertical guide line */}
      <div className="absolute left-3 top-2 bottom-2 w-px bg-cream-400" aria-hidden />
      <ol className="space-y-1.5">
        {steps.map((s, i) => {
          const meta = statusMeta(s.status);
          const active = activeStepId === s.id;
          const startedTs = s.startedAt
            ? typeof s.startedAt === 'string'
              ? new Date(s.startedAt).getTime()
              : s.startedAt.getTime()
            : null;
          const finishedTs = s.finishedAt
            ? typeof s.finishedAt === 'string'
              ? new Date(s.finishedAt).getTime()
              : s.finishedAt.getTime()
            : null;
          const ganttLeft =
            window.span && startedTs != null
              ? ((startedTs - (window.min ?? 0)) / window.span) * 100
              : 0;
          const ganttWidth =
            window.span && startedTs != null && finishedTs != null
              ? Math.max(2, ((finishedTs - startedTs) / window.span) * 100)
              : window.span && startedTs != null
              ? 2
              : 0;

          return (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => onSelect(s.id)}
                className={`relative w-full text-left pl-8 pr-3 py-2.5 rounded-lg transition-all duration-150 group ${
                  active
                    ? 'bg-cream-100 ring-1 ring-claude-orange shadow-soft'
                    : 'hover:bg-cream-50 border border-transparent hover:border-cream-400'
                }`}
              >
                {/* status pip on the rail */}
                <span
                  className="absolute left-[7px] top-3.5 w-3 h-3 rounded-full ring-2 ring-white"
                  style={{ background: meta.ring }}
                  aria-hidden
                />
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="font-mono text-xs text-ink-900 truncate">
                      {s.nodeId}
                    </span>
                    <span className="text-[10px] uppercase tracking-wide text-ink-400 shrink-0">
                      {s.nodeType}
                    </span>
                    {s.attempt > 1 && (
                      <span className="text-[10px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 shrink-0">
                        #{s.attempt}
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${meta.badge}`}
                  >
                    {meta.label}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-ink-500">
                  <span>{fmtRelTime(s.startedAt, window.min)}</span>
                  <span>{fmtDuration(s.durationMs)}</span>
                </div>
                {showGantt && window.span > 0 && (
                  <div className="mt-1.5 h-1 bg-cream-200 rounded relative overflow-hidden">
                    <div
                      className="absolute top-0 bottom-0 rounded"
                      style={{
                        left: `${ganttLeft}%`,
                        width: `${ganttWidth}%`,
                        background: meta.ring,
                        opacity: 0.7,
                      }}
                    />
                  </div>
                )}
                {s.errorMessage && (
                  <div className="mt-1 text-[10px] text-red-600 truncate">
                    {s.errorMessage}
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 text-[10px] text-ink-400 pl-8">
        共 {steps.length} 步 · 点击任意步骤查看详情
      </div>
    </div>
  );
}

export default StepTimeline;
