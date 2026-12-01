'use client';

/**
 * FeaturePieChart —— /settings/analytics「能力使用分布 · 近 30 天」饼图
 *
 * 与 AgentTrendChart 同批拆分, 服务于 page.tsx 的 next/dynamic 懒加载策略,
 * 把 recharts 的 PieChart 模块从 /settings/analytics 首屏剥离出去。
 */

import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';

const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'rgb(var(--fg-muted))',
  'rgb(var(--fg))',
];

export interface FeatureDatum {
  feature: string;
  count: number;
}

export function FeaturePieChart({ data }: { data: FeatureDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <PieChart>
        <Pie
          data={data}
          dataKey="count"
          nameKey="feature"
          cx="50%"
          cy="50%"
          outerRadius={80}
          label={{ fill: 'rgb(var(--fg-muted))' }}
          stroke="rgb(var(--bg-elev))"
        >
          {data.map((_, i) => (
            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
          ))}
        </Pie>
        <Tooltip
          contentStyle={{
            background: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
          }}
        />
      </PieChart>
    </ResponsiveContainer>
  );
}
