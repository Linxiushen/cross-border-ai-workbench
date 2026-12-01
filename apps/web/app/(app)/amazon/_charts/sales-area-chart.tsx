'use client';

/**
 * SalesAreaChart —— /amazon Overview 顶部「每日销售额（30 天）」面积图
 *
 * Stream B 拆分:把 recharts 从 page.tsx 顶层挪到本文件,
 * page.tsx 再以 next/dynamic(ssr:false) 懒加载,使
 * /amazon 首屏 JS 从 261 KB 降到 ~135 KB。
 */

import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface SalesAreaDatum {
  day: string;
  amount: number;
  orders: number;
}

export function SalesAreaChart({ data }: { data: SalesAreaDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <AreaChart data={data}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="day" tick={{ fontSize: 11 }} />
        <YAxis tickFormatter={(v) => `$${v}`} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(v: any) => (typeof v === 'number' ? `$${v.toFixed(2)}` : v)} />
        <Area type="monotone" dataKey="amount" stroke="#9383BC" fill="#9383BC" fillOpacity={0.4} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
