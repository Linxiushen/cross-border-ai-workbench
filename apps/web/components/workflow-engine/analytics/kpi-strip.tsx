'use client';

import { useMemo } from 'react';
import type { WfKpiStrip, WfSlaBurn } from '@/lib/api-ext';
import { cn } from '@/lib/cn';

/**
 * Top-of-dashboard KPI strip: 5 tiles + an SLA-burn gauge.
 *
 * Reuses the cream / ink / claude-orange palette tokens.
 * Designed to be readable at a glance — large numbers, single line of context,
 * "tap to drill" affordance via subtle hover on every tile.
 */
export function KpiStrip({
  kpi,
  windowDays,
  loading,
}: {
  kpi: WfKpiStrip | null;
  windowDays: number;
  loading?: boolean;
}) {
  const empty = useMemo(() => !kpi || kpi.totalRuns === 0, [kpi]);
  if (loading || !kpi) {
    return (
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-24 rounded-xl bg-cream-100 animate-pulse" />
        ))}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
      <Tile label={`运行总数 · ${windowDays}d`} value={kpi.totalRuns.toLocaleString()} hint={empty ? '暂无运行' : undefined} />
      <Tile
        label="成功率"
        value={`${(kpi.successRate * 100).toFixed(1)}%`}
        hint={`成功 ${kpi.succeeded} / 失败 ${kpi.failed}`}
        tone={kpi.successRate >= 0.99 ? 'good' : kpi.successRate >= 0.95 ? 'warn' : 'bad'}
      />
      <Tile label="p50 延迟" value={fmtMs(kpi.p50Ms)} hint={`avg ${fmtMs(kpi.avgMs)}`} />
      <Tile label="p95 延迟" value={fmtMs(kpi.p95Ms)} hint={`p99 ${fmtMs(kpi.p99Ms)}`} />
      <Tile label="运行中" value={String(kpi.running)} hint={kpi.lastRunAt ? `最近 ${rel(kpi.lastRunAt)}` : '从未运行'} />
      <SlaBurnTile burn={kpi.slaBurn} />
    </div>
  );
}

function Tile({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'good' | 'warn' | 'bad';
}) {
  return (
    <div className={`material-card rounded-[22px] p-4 ${tone === 'good' ? 'tone-mint' : tone === 'warn' ? 'tone-butter' : tone === 'bad' ? 'tone-peach' : ''}`}>
      <div className="text-[11px] uppercase tracking-wide text-ink-400">{label}</div>
      <div
        className={cn(
          'text-2xl font-semibold mt-0.5',
          tone === 'good' && 'text-emerald-600',
          tone === 'warn' && 'text-amber-600',
          tone === 'bad' && 'text-red-600',
          !tone && 'text-ink-900',
        )}
      >
        {value}
      </div>
      {hint && <div className="text-[11px] text-ink-500 mt-1">{hint}</div>}
    </div>
  );
}

function SlaBurnTile({ burn }: { burn: WfSlaBurn }) {
  const pct = Math.min(100, Math.max(0, burn.burnRatio * 100));
  const tone = burn.status === 'over' ? 'bad' : burn.status === 'warn' ? 'warn' : 'good';
  const targetPct = (burn.targetSuccessRate * 100).toFixed(1);
  return (
    <div className="material-card tone-lavender rounded-[22px] p-4">
      <div className="text-[11px] uppercase tracking-wide text-ink-400">SLO 燃尽 (目标 {targetPct}%)</div>
      <div
        className={cn(
          'text-2xl font-semibold mt-0.5',
          tone === 'good' && 'text-emerald-600',
          tone === 'warn' && 'text-amber-600',
          tone === 'bad' && 'text-red-600',
        )}
      >
        {pct.toFixed(0)}%
      </div>
      <div className="mt-1 h-1.5 rounded-full bg-cream-100 overflow-hidden">
        <div
          className={cn(
            'h-full rounded-full transition-all',
            tone === 'good' && 'bg-emerald-500',
            tone === 'warn' && 'bg-amber-500',
            tone === 'bad' && 'bg-red-500',
          )}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      <div className="text-[11px] text-ink-500 mt-1">{burn.failed} / 预算 {burn.errorBudget}</div>
    </div>
  );
}

function fmtMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

function rel(iso: string): string {
  const t = new Date(iso).getTime();
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}s 前`;
  if (s < 3600) return `${Math.floor(s / 60)}m 前`;
  if (s < 86400) return `${Math.floor(s / 3600)}h 前`;
  return `${Math.floor(s / 86400)}d 前`;
}
