'use client';

/**
 * ReturnsPieChart —— /amazon Overview「退货原因分布」环形图
 *
 * 与 SalesAreaChart / BsrLineChart 同批拆分,page.tsx 通过 next/dynamic
 * 懒加载本组件,以彻底剥离 recharts 的 PieChart 模块出首屏 chunk。
 */

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';

export interface ReturnsDatum {
  name: string;
  value: number;
  color: string;
}

export function ReturnsPieChart({ data }: { data: ReturnsDatum[] }) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius={48} outerRadius={72} paddingAngle={2}>
          {data.map((d, i) => (
            <Cell key={i} fill={d.color} />
          ))}
        </Pie>
        <Tooltip />
      </PieChart>
    </ResponsiveContainer>
  );
}
