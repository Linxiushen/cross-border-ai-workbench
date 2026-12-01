'use client';

import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { api } from '@/lib/api';
import { DynamicChartFallback } from '@/components/skeletons/chart-skeleton';
import { LoadError } from '@/components/ui/load-error';
import { friendlyError } from '@/lib/error-message';

/**
 * /settings/analytics — 用户数据分析页。
 *
 * Stream B 拆分: 把 4 张 recharts 卡片拆成 _charts/<name>-chart.tsx,
 * 各自携带本地 recharts import, 再以 next/dynamic(ssr:false) 懒加载。
 * 之前已有过整页 dynamic-load analytics-charts.tsx 的版本, 这一轮进一步
 * 拆成 per-chart 的粒度 —— 这样首屏不仅不背 recharts, 每张卡片的代码
 * 拆分边界也更细, 利于按 chunk 缓存。
 * Loading fallback 由 components/skeletons/chart-skeleton 的 'analytics' 变体提供,
 * 内含 KPI strip + 2 折线 + 1 柱图, 与最终 4 张卡片的总占位高度一致。
 */
const AgentTrendChart = dynamic(
  () => import('./_charts/agent-trend-chart').then((m) => m.AgentTrendChart),
  {
    ssr: false,
    loading: () => <DynamicChartFallback variant="single" height={240} label="加载趋势…" />,
  },
);

const FeaturePieChart = dynamic(
  () => import('./_charts/feature-pie-chart').then((m) => m.FeaturePieChart),
  {
    ssr: false,
    loading: () => <DynamicChartFallback variant="single" height={240} label="加载分布…" />,
  },
);

const LatencyBarChart = dynamic(
  () => import('./_charts/latency-bar-chart').then((m) => m.LatencyBarChart),
  {
    ssr: false,
    loading: () => <DynamicChartFallback variant="single" height={240} label="加载延迟…" />,
  },
);

const RevenueBarChart = dynamic(
  () => import('./_charts/revenue-bar-chart').then((m) => m.RevenueBarChart),
  {
    ssr: false,
    loading: () => <DynamicChartFallback variant="single" height={240} label="加载收入…" />,
  },
);

export default function AnalyticsPage() {
  const [summary, setSummary] = useState<any>(null);
  const [trend, setTrend] = useState<any[]>([]);
  const [features, setFeatures] = useState<any[]>([]);
  const [latency, setLatency] = useState<any[]>([]);
  const [revenue, setRevenue] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [s, t, f, l, r] = await Promise.all([
        api.analyticsSummary(),
        api.analyticsAgentTrend(14),
        api.analyticsFeatures(30),
        api.analyticsLatency(14),
        api.analyticsRevenue(30),
      ]);
      setSummary(s); setTrend(t as any); setFeatures(f as any); setLatency(l as any); setRevenue(r as any);
    } catch (error) {
      setLoadError(friendlyError(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-6xl mx-auto">
      <div className="mb-10">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">数据分析</h1>
        <p className="text-ink-500 mt-2">14–30 天用量、收入、性能</p>
      </div>

      {loading ? <p role="status" className="py-12 text-sm text-ink-400">正在加载数据分析…</p> : loadError ? (
        <LoadError title="数据分析加载失败" message={loadError} onRetry={() => void refresh()} />
      ) : summary && <>
      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
        <Kpi label="积分余额" value={summary.balance.toLocaleString()} color="text-claude-600" />
        <Kpi label="近 7 天任务" value={summary.jobs7d.toLocaleString()} />
        <Kpi label="近 30 天任务" value={summary.jobs30d.toLocaleString()} />
        <Kpi label="终身收入" value={`$${summary.lifetimeRevenue.toFixed(2)}`} />
        <Kpi label="终身订单" value={summary.lifetimeOrders.toLocaleString()} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title="Agent 调用趋势 · 近 14 天">
          {trend.length === 0 ? (
            <Empty>暂无数据，先在 Chat 跑几个任务</Empty>
          ) : (
            <AgentTrendChart data={trend} />
          )}
        </Card>

        <Card title="能力使用分布 · 近 30 天">
          {features.length === 0 ? <Empty>暂无数据</Empty> : <FeaturePieChart data={features} />}
        </Card>

        <Card title="P95 延迟（按能力）· 近 14 天">
          {latency.length === 0 ? <Empty>暂无数据</Empty> : <LatencyBarChart data={latency} />}
        </Card>

        <Card title="收入趋势 · 近 30 天">
          {revenue.length === 0 ? (
            <Empty>暂无收入数据，去试试 /settings/billing</Empty>
          ) : (
            <RevenueBarChart data={revenue} />
          )}
        </Card>
      </div>

      <div className="mt-8 p-4 bg-cream-200/60 border border-cream-400 rounded-xl text-xs text-ink-500">
        <span className="font-medium text-ink-700">数据源：</span>
        当前从 PostgreSQL 聚合（适合 &lt; 10K events/day）。生产规模 &gt; 1M events/day 建议接 ClickHouse，
        ETL 从 PG audit_log + image_jobs + payment_orders 推送过去。Schema 见 PRD §6.7。
      </div>
      </>}
    </main>
  );
}

function Kpi({ label, value, color = 'text-ink-900' }: { label: string; value: string; color?: string }) {
  return (
    <div className="bg-white border border-cream-400 rounded-xl p-4">
      <div className="text-[10px] uppercase tracking-wider text-ink-400">{label}</div>
      <div className={`font-serif text-2xl mt-1 ${color}`}>{value}</div>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5">
      <h2 className="font-serif text-lg text-ink-900 mb-3">{title}</h2>
      {children}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="h-60 flex items-center justify-center text-ink-400 text-sm">{children}</div>;
}
