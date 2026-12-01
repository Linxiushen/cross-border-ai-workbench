'use client';

import {
  CartesianGrid,
  Line,
  LineChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { WfLatencyPercentiles, WfLatencyPoint } from '@/lib/api-ext';

/**
 * Latency percentile bands over time — p50 / p95 / p99 per bucket.
 * Y axis is milliseconds with a readable formatter.
 */
export function LatencyPercentiles({
  data,
  height = 260,
}: {
  data: WfLatencyPercentiles | null;
  height?: number;
}) {
  if (!data || data.points.length === 0) {
    return (
      <div
        className="rounded-xl border border-ink-100 bg-white p-4 flex items-center justify-center text-sm text-ink-400"
        style={{ height }}
      >
        暂无延迟数据
      </div>
    );
  }
  const series = data.points.map((p: WfLatencyPoint) => ({
    ...p,
    bucketShort: formatBucket(p.bucket, data.sizeSec),
  }));
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-4">
      <h3 className="text-sm font-semibold text-ink-900">延迟分位数</h3>
      <p className="text-xs text-ink-500 mt-0.5">仅统计 succeeded 的运行,按 {bucketLabel(data.sizeSec)} 桶聚合</p>
      <div style={{ height }} className="mt-3">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={series} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
            <XAxis dataKey="bucketShort" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
            <YAxis tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} tickFormatter={fmtMsAxis} />
            <Tooltip
              contentStyle={{
                backgroundColor: 'rgb(var(--bg-elev))',
                color: 'rgb(var(--fg))',
                border: '1px solid rgb(var(--border))',
                borderRadius: 8,
                fontSize: 12,
              }}
              formatter={(v: any, name: any) => [fmtMs(Number(v)), name]}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Line type="monotone" dataKey="p50" name="p50" stroke="#10B981" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="p95" name="p95" stroke="#0F8F6F" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="p99" name="p99" stroke="#EF4444" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="avg" name="avg" stroke="rgb(var(--fg-muted))" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
          </LineChart>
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
    const day = d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' });
    const hour = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${day} ${hour}`;
  }
  return d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit' });
}

function fmtMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

function fmtMsAxis(ms: number): string {
  if (ms < 1000) return `${ms}`;
  if (ms < 60_000) return `${Math.round(ms / 100) / 10}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 6000) / 10}m`;
  return `${Math.round(ms / 360_000) / 10}h`;
}
