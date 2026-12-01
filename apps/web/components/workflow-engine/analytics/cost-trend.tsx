'use client';

import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { WfCostTrend } from '@/lib/api-ext';

/**
 * Cost trend over time. We render two stacked tracks:
 *   - bars  → credits consumed per day (when credit_ledger has entries for this workflow)
 *   - area  → daily runtime-seconds (proxy when credits are absent — keeps the chart alive
 *             for demo data that hasn't wired credit tracking yet)
 *
 * Days come pre-aggregated from the API. We tolerate sparse days by inserting zeros.
 */
export function CostTrend({
  data,
  height = 240,
}: {
  data: WfCostTrend | null;
  height?: number;
}) {
  const series = useMemo(() => {
    if (!data) return [];
    return data.series.map((p) => ({ ...p, day: p.day.slice(5) /* MM-DD */ }));
  }, [data]);

  if (!data || series.length === 0) {
    return (
      <div
        className="rounded-xl border border-ink-100 bg-white p-4 flex items-center justify-center text-sm text-ink-400"
        style={{ height }}
      >
        暂无成本数据
      </div>
    );
  }
  const hasCredits = series.some((p) => p.credits > 0);
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-4">
      <h3 className="text-sm font-semibold text-ink-900">成本趋势</h3>
      <p className="text-xs text-ink-500 mt-0.5">
        {hasCredits ? '柱 = credits 消耗' : '柱 = credits 消耗 (尚无数据)'} · 面积 = 运行总耗时 (秒)
      </p>
      <div style={{ height }} className="mt-3">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={series} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
            <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
            <YAxis yAxisId="left" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} allowDecimals={false} />
            <YAxis
              yAxisId="right"
              orientation="right"
              tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }}
              allowDecimals={false}
              tickFormatter={(v) => fmtSeconds(Number(v))}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: 'rgb(var(--bg-elev))',
                color: 'rgb(var(--fg))',
                border: '1px solid rgb(var(--border))',
                borderRadius: 8,
                fontSize: 12,
              }}
              formatter={(v: any, name: any) =>
                name === 'runtimeSec'
                  ? [fmtSeconds(Number(v)), '运行总耗时']
                  : name === 'credits'
                    ? [`${v} credits`, '消耗']
                    : [v, name]
              }
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Area
              yAxisId="right"
              type="monotone"
              dataKey="runtimeSec"
              name="运行总耗时"
              fill="#EFE6D9"
              stroke="#D6C9B0"
              fillOpacity={0.6}
            />
            <Bar yAxisId="left" dataKey="credits" name="credits" fill="#0F8F6F" radius={[4, 4, 0, 0]} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function fmtSeconds(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${(s / 60).toFixed(1)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}
