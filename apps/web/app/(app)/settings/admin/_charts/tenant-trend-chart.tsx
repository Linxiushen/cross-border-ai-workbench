'use client';

import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis,
  Tooltip, Legend, CartesianGrid, ReferenceLine,
} from 'recharts';

/**
 * Tenant daily-cost trend chart for /settings/admin (BudgetsPanel → TenantTrend).
 *
 * Split into its own module so it's lazy-loaded via next/dynamic. Only renders inside
 * an expanded budget row, so most admin sessions never load this chunk.
 */

export interface TenantTrendPoint {
  day: string;
  total: number;
  cumulative: number;
}

export function TenantTrendChart({ data, softCapUsd }: { data: TenantTrendPoint[]; softCapUsd: number }) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tickFormatter={(v) => `$${v.toFixed(2)}`} tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip contentStyle={{ background: 'rgb(var(--bg-elev))', color: 'rgb(var(--fg))', border: '1px solid rgb(var(--border))' }} formatter={(v: any) => (typeof v === 'number' ? `$${v.toFixed(4)}` : String(v))} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Line type="monotone" dataKey="total" stroke="#3b82f6" name="每日花费" dot={false} strokeWidth={2} />
        <Line type="monotone" dataKey="cumulative" stroke="#dc2626" name="累计" dot={false} strokeDasharray="4 4" />
        <ReferenceLine y={softCapUsd} stroke="#d97706" strokeDasharray="2 2" label={{ value: 'Soft cap', fontSize: 10, fill: '#d97706' }} />
      </LineChart>
    </ResponsiveContainer>
  );
}
