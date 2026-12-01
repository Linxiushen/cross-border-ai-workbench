'use client';

import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Actual vs Forecast 折线图（累计 USD）。
 *   - actual: 当月实际每日花费（按日单点，cum 由本组件累加）
 *   - forecast: 未来每日预测（含 lower / upper 带）
 *   - limit: 预算线（可选）
 */
export function BudgetChart({
  actual,
  forecast,
  limit,
}: {
  actual: Array<{ day: string; costUsd: number }>;
  forecast: Array<{ day: string; costUsd: number; lower: number; upper: number }>;
  limit: number | null;
}) {
  // 把每日成本变成累计
  let cum = 0;
  const actualCum = actual.map((p) => {
    cum += p.costUsd;
    return { day: p.day, actual: round2(cum) };
  });
  const lastActualCum = actualCum.length ? actualCum[actualCum.length - 1].actual : 0;

  // forecast 段：用累计基线推
  let fcum = lastActualCum;
  let lcum = lastActualCum;
  let ucum = lastActualCum;
  const forecastCum = forecast.map((p) => {
    fcum += p.costUsd;
    lcum += p.lower;
    ucum += p.upper;
    return {
      day: p.day,
      forecast: round2(fcum),
      band: [round2(lcum), round2(ucum)] as [number, number],
    };
  });

  // 合并
  const merged: Array<{
    day: string;
    actual?: number;
    forecast?: number;
    band?: [number, number];
  }> = [
    ...actualCum.map((p) => ({ day: p.day, actual: p.actual })),
    ...forecastCum.map((p) => ({ day: p.day, forecast: p.forecast, band: p.band })),
  ];

  // 给 forecast 起点接上 actual 末值（避免视觉断裂）
  if (actualCum.length && forecastCum.length) {
    const lastDay = actualCum[actualCum.length - 1];
    const idx = merged.findIndex((m) => m.day === lastDay.day);
    if (idx >= 0) {
      merged[idx] = { ...merged[idx], forecast: lastActualCum, band: [lastActualCum, lastActualCum] };
    }
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={merged} margin={{ top: 10, right: 24, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 10, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} tickFormatter={(v) => `$${v}`} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
            fontSize: 12,
          }}
          formatter={(value: any, name: any) => {
            if (name === 'band') return null;
            if (typeof value === 'number') return [`$${value.toFixed(2)}`, name];
            return [value, name];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {limit && limit > 0 && (
          <ReferenceLine
            y={limit}
            stroke="#D97757"
            strokeDasharray="4 4"
            label={{ value: `预算 $${limit.toFixed(0)}`, fill: '#D97757', fontSize: 11, position: 'insideTopRight' }}
          />
        )}
        <Area
          type="monotone"
          dataKey="band"
          stroke="none"
          fill="#D97757"
          fillOpacity={0.12}
          name="信心带"
          isAnimationActive={false}
        />
        <Line
          type="monotone"
          dataKey="actual"
          stroke="var(--chart-1)"
          strokeWidth={2}
          dot={false}
          name="实际"
          isAnimationActive={false}
          connectNulls
        />
        <Line
          type="monotone"
          dataKey="forecast"
          stroke="#D97757"
          strokeWidth={2}
          strokeDasharray="5 4"
          dot={false}
          name="预测"
          isAnimationActive={false}
          connectNulls
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
