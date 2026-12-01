'use client';

/**
 * BsrLineChart —— /amazon Overview 「BSR 趋势」14 天折线图
 *
 * 与 SalesAreaChart 同步拆分,服务于 page.tsx 的 next/dynamic 懒加载策略。
 */

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface BsrLineDatum {
  day: string;
  rank: number;
}

export function BsrLineChart({ data }: { data: BsrLineDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={160}>
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="day" tick={{ fontSize: 10 }} />
        <YAxis reversed tick={{ fontSize: 10 }} />
        <Tooltip formatter={(v: any) => (typeof v === 'number' ? `#${v.toLocaleString()}` : v)} />
        <Line type="monotone" dataKey="rank" stroke="#9383BC" strokeWidth={1.5} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
