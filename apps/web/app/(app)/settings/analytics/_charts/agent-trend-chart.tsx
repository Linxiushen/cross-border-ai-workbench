'use client';

/**
 * AgentTrendChart —— /settings/analytics「Agent 调用趋势 · 近 14 天」折线图
 *
 * Stream B 拆分: 与 /amazon 的策略一致, 把 recharts 从 page.tsx 顶层挪到本文件,
 * page.tsx 再以 next/dynamic(ssr:false) 懒加载, 让 /settings/analytics 首屏
 * 不再背 recharts (~95 KB gz)。
 */

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface AgentTrendDatum {
  day: string;
  jobs: number;
  credits: number;
}

export function AgentTrendChart({ data }: { data: AgentTrendDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <LineChart data={data}>
        <CartesianGrid stroke="rgb(var(--border))" strokeDasharray="3 3" />
        <XAxis dataKey="day" stroke="rgb(var(--fg-muted))" fontSize={11} />
        <YAxis stroke="rgb(var(--fg-muted))" fontSize={11} />
        <Tooltip
          contentStyle={{
            background: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
          }}
        />
        <Legend />
        <Line
          type="monotone"
          dataKey="jobs"
          stroke="#9383BC"
          strokeWidth={2}
          dot={false}
          name="任务数"
        />
        <Line
          type="monotone"
          dataKey="credits"
          stroke="var(--chart-2)"
          strokeWidth={2}
          dot={false}
          name="积分消耗"
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
