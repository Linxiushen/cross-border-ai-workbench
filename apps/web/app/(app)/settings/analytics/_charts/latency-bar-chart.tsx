'use client';

/**
 * LatencyBarChart —— /settings/analytics「P95 延迟（按能力）· 近 14 天」横向柱图
 *
 * 与 AgentTrendChart / FeaturePieChart 同批拆分, page.tsx 通过 next/dynamic
 * 懒加载本组件, 把 recharts BarChart 模块从首屏 chunk 中剥离。
 */

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface LatencyDatum {
  feature: string;
  p95_ms: number;
}

export function LatencyBarChart({ data }: { data: LatencyDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} layout="vertical">
        <CartesianGrid stroke="rgb(var(--border))" strokeDasharray="3 3" />
        <XAxis type="number" stroke="rgb(var(--fg-muted))" fontSize={11} unit="ms" />
        <YAxis
          dataKey="feature"
          type="category"
          stroke="rgb(var(--fg-muted))"
          fontSize={11}
          width={140}
        />
        <Tooltip
          contentStyle={{
            background: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
          }}
        />
        <Bar dataKey="p95_ms" fill="#9383BC" name="P95 (ms)" />
      </BarChart>
    </ResponsiveContainer>
  );
}
