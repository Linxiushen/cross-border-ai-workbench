'use client';

import {
  ResponsiveContainer, AreaChart, Area, LineChart, Line, XAxis, YAxis,
  Tooltip, Legend, CartesianGrid, Brush,
} from 'recharts';

/**
 * Daily-cost stacked area chart for /settings/admin (CostPanel).
 *
 * Split into its own module so the recharts bundle (~95 KB gz with Brush + AreaChart) is
 * code-split via next/dynamic and excluded from the admin page first-load. The page only
 * mounts this chunk when the 'cost' tab is active (CostPanel renders only then), so users
 * landing on other tabs never download recharts.
 */

const TIER_COLORS = { haiku: '#10b981', sonnet: '#3b82f6', opus: '#dc2626' };

export interface DailyCostSeriesPoint {
  day: string;
  actualUsd: { haiku: number; sonnet: number; opus: number };
  baselineOpusUsd: number;
}

export function DailyCostChart({ series }: { series: DailyCostSeriesPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height={340}>
      <AreaChart data={series.map((s) => ({
        day: s.day,
        haiku: s.actualUsd.haiku,
        sonnet: s.actualUsd.sonnet,
        opus: s.actualUsd.opus,
        baseline: s.baselineOpusUsd,
      }))}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 12, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tickFormatter={(v) => `$${v.toFixed(2)}`} tick={{ fontSize: 12, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip contentStyle={{ background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }} formatter={(v: any) => (typeof v === 'number' ? `$${v.toFixed(4)}` : String(v))} />
        <Legend />
        <Area type="monotone" dataKey="haiku" stackId="1" stroke={TIER_COLORS.haiku} fill={TIER_COLORS.haiku} fillOpacity={0.6} />
        <Area type="monotone" dataKey="sonnet" stackId="1" stroke={TIER_COLORS.sonnet} fill={TIER_COLORS.sonnet} fillOpacity={0.6} />
        <Area type="monotone" dataKey="opus" stackId="1" stroke={TIER_COLORS.opus} fill={TIER_COLORS.opus} fillOpacity={0.6} />
        <Line type="monotone" dataKey="baseline" stroke="rgb(var(--fg-muted))" strokeDasharray="4 4" dot={false} name="若全 Opus" />
        {series.length > 7 && (
          <Brush
            dataKey="day"
            height={28}
            stroke="var(--chart-1)"
            fill="var(--canvas-bg)"
            travellerWidth={8}
            // 初始只显示最后 14 天，剩余可拖动放大
            startIndex={Math.max(0, series.length - 14)}
            endIndex={series.length - 1}
          />
        )}
      </AreaChart>
    </ResponsiveContainer>
  );
}
