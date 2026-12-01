'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export type CostSeriesPoint = {
  day: string;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  runs: number;
};

export function CostSeriesChart({ data }: { data: CostSeriesPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Line type="monotone" dataKey="costUsd" name="Cost USD" stroke="#9383BC" strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="runs" name="Runs" stroke="#3861A1" strokeWidth={1.5} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export type ModelAgg = {
  model: string;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  runs: number;
};

export function CostByModelChart({ data }: { data: ModelAgg[] }) {
  const palette = ['#9383BC', '#3861A1', '#5C8FCC', '#8FB5DC', '#D6A88A', '#A8C8E4'];
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis dataKey="model" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Bar dataKey="costUsd" name="Cost USD">
          {data.map((_, i) => (
            <Cell key={i} fill={palette[i % palette.length]} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export type ToolAgg = {
  toolName: string;
  costUsd: number;
  avgDurationMs: number;
  calls: number;
};

export function CostByToolChart({ data }: { data: ToolAgg[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data.slice(0, 12)} layout="vertical" margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" />
        <XAxis type="number" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} />
        <YAxis dataKey="toolName" type="category" tick={{ fontSize: 11, fill: 'rgb(var(--fg-muted))' }} width={130} />
        <Tooltip
          contentStyle={{
            backgroundColor: 'rgb(var(--bg-elev))',
            color: 'rgb(var(--fg))',
            border: '1px solid rgb(var(--border))',
            borderRadius: 8,
            fontSize: 12,
          }}
        />
        <Bar dataKey="calls" name="Calls" fill="#3861A1" />
      </BarChart>
    </ResponsiveContainer>
  );
}
