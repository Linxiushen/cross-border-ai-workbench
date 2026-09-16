'use client';

/**
 * RevenueBarChart —— /settings/analytics「收入趋势 · 近 30 天」柱图
 *
 * 与同目录其它 _charts 同批拆分, page.tsx 通过 next/dynamic 懒加载本组件,
 * 完成 recharts 从 /settings/analytics 首屏的彻底剥离。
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

export interface RevenueDatum {
  day: string;
  revenue: number;
}

export function RevenueBarChart({ data }: { data: RevenueDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data}>
        <CartesianGrid stroke="#EDE9DF" strokeDasharray="3 3" />
        <XAxis dataKey="day" stroke="#8A857F" fontSize={11} />
        <YAxis stroke="#8A857F" fontSize={11} />
        <Tooltip
          contentStyle={{
            background: '#FAF9F5',
            border: '1px solid #E5E0D5',
            borderRadius: 8,
          }}
        />
        <Bar dataKey="revenue" fill="#1F1E1D" name="收入 ($)" />
      </BarChart>
    </ResponsiveContainer>
  );
}
