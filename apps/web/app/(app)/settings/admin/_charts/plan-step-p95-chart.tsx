'use client';

import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis,
  Tooltip, Legend, CartesianGrid,
} from 'recharts';

/**
 * Plan-step P95 trend line chart for /settings/admin (ChainsPanel).
 *
 * Split into its own module so it's lazy-loaded via next/dynamic. Recharts ships
 * eagerly otherwise and dominates the admin page first-load bundle.
 */

export interface PlanStepSeriesPoint {
  day: string;
  toolName: string;
  p95Ms: number;
}

export function PlanStepP95TrendChart({ series }: { series: PlanStepSeriesPoint[] }) {
  // 透视成 wide format: { day, <toolName1>: p95, <toolName2>: p95, ... }
  const byDay = new Map<string, any>();
  for (const r of series) {
    if (!byDay.has(r.day)) byDay.set(r.day, { day: r.day });
    byDay.get(r.day)[r.toolName] = r.p95Ms;
  }
  const chartData = Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
  const tools = Array.from(new Set(series.map((s) => s.toolName))).sort();
  const palette = ['#3b82f6', '#10b981', '#dc2626', '#d97706', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#6366f1', '#f97316'];
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={chartData}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis
          tickFormatter={(v) => `${(v / 1000).toFixed(1)}s`}
          tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }}
          label={{ value: 'P95 latency', angle: -90, position: 'insideLeft', style: { fontSize: 10, fill: 'rgb(var(--fg-muted))' } }}
        />
        <Tooltip contentStyle={{ background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }} formatter={(v: any) => (typeof v === 'number' ? `${(v / 1000).toFixed(2)}s` : '-')} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {tools.slice(0, 10).map((t, i) => (
          <Line
            key={t}
            type="monotone"
            dataKey={t}
            stroke={palette[i % palette.length]}
            strokeWidth={2}
            dot={{ r: 2 }}
            connectNulls
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
