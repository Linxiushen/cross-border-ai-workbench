'use client';

import {
  Area,
  AreaChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { WfSuccessRate, WfSuccessRatePoint } from '@/lib/api-ext';

/**
 * Success-rate over time. Area = total runs, line = success rate %.
 * Buckets come pre-bucketed from the API (hour/6h/day) — we just render them.
 */
export function SuccessRateChart({
  data,
  height = 260,
}: {
  data: WfSuccessRate | null;
  height?: number;
}) {
  if (!data || data.points.length === 0) {
    return (
      <div
        className="rounded-xl border border-ink-100 bg-white p-4 flex items-center justify-center text-sm text-ink-400"
        style={{ height }}
      >
        暂无数据
      </div>
    );
  }
  const series = data.points.map((p: WfSuccessRatePoint) => ({
    ...p,
    bucketShort: formatBucket(p.bucket, data.sizeSec),
    successPct: Math.round(p.successRate * 100),
  }));
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-4">
      <h3 className="text-sm font-semibold text-ink-900">成功率趋势</h3>
      <p className="text-xs text-ink-500 mt-0.5">按 {bucketLabel(data.sizeSec)} 桶聚合;线 = 成功率,柱 = 失败次数</p>
      <div style={{ height }} className="mt-3">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={series} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
            <XAxis dataKey="bucketShort" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
            <YAxis
              yAxisId="left"
              tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }}
              domain={[0, 100]}
              tickFormatter={(v) => `${v}%`}
            />
            <YAxis
              yAxisId="right"
              orientation="right"
              tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }}
              allowDecimals={false}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: 'rgb(var(--bg-elev))',
                color: 'rgb(var(--fg))',
                border: '1px solid rgb(var(--border))',
                borderRadius: 8,
                fontSize: 12,
              }}
              formatter={(value: any, name: any) =>
                name === 'successPct' ? [`${value}%`, '成功率'] : [value, name === 'failed' ? '失败' : name === 'total' ? '总数' : name]
              }
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Area
              yAxisId="right"
              type="monotone"
              dataKey="total"
              name="总数"
              fill="#EFE6D9"
              stroke="#D6C9B0"
              fillOpacity={0.6}
            />
            <Line
              yAxisId="left"
              type="monotone"
              dataKey="successPct"
              name="成功率"
              stroke="#10B981"
              strokeWidth={2}
              dot={false}
            />
            <Line
              yAxisId="right"
              type="monotone"
              dataKey="failed"
              name="失败"
              stroke="#EF4444"
              strokeWidth={2}
              dot={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function bucketLabel(sizeSec: number): string {
  if (sizeSec <= 3600) return '1 小时';
  if (sizeSec <= 6 * 3600) return '6 小时';
  return '1 天';
}

function formatBucket(iso: string, sizeSec: number): string {
  const d = new Date(iso);
  if (sizeSec <= 6 * 3600) {
    // hour or 6h — show HH:00 or MM/DD HH:00
    const day = d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' });
    const hour = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${day} ${hour}`;
  }
  return d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' });
}
