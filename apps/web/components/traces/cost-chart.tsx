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
        <CartesianGrid strokeDasharray="3 3" stroke="#EFE6D9" />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#7A6E5D' }} />
        <YAxis tick={{ fontSize: 11, fill: '#7A6E5D' }} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'white',
            border: '1px solid #EFE6D9',
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Line type="monotone" dataKey="costUsd" stroke="#CC785C" strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
