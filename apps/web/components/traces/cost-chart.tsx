'use client';

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export type CostSeriesPoint = { day: string; costUsd: number };

export function CostChart({ series }: { series: CostSeriesPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={series} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Line type="monotone" dataKey="costUsd" stroke="#9383BC" strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
