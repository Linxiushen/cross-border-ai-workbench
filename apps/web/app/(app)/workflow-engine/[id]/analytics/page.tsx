'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  workflowEngineApi,
  type WfAnalyticsOverview,
  type WfCostTrend,
  type WfFailureHeatmap,
  type WfTopFailingNode,
} from '@/lib/api-ext';
import { KpiStrip } from '@/components/workflow-engine/analytics/kpi-strip';
import { FailureHeatmap } from '@/components/workflow-engine/analytics/failure-heatmap';
import { DynamicChartFallback } from '@/components/skeletons/chart-skeleton';

// Dynamic-load the 3 recharts-backed chart components — recharts (~95KB gz) is excluded from
// the first-load chunk of this deep-link analytics view. Each falls back to a DynamicChartFallback
// of matching height so the layout doesn't jump when the chunk lands.
const SuccessRateChart = dynamic(
  () => import('@/components/workflow-engine/analytics/success-rate-chart').then((m) => ({ default: m.SuccessRateChart })),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={260} /> },
);
const LatencyPercentiles = dynamic(
  () => import('@/components/workflow-engine/analytics/latency-percentiles').then((m) => ({ default: m.LatencyPercentiles })),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={260} /> },
);
const CostTrend = dynamic(
  () => import('@/components/workflow-engine/analytics/cost-trend').then((m) => ({ default: m.CostTrend })),
  { ssr: false, loading: () => <DynamicChartFallback variant="single" height={240} /> },
);

const WINDOW_PRESETS: Array<{ days: number; label: string }> = [
  { days: 1, label: '24 小时' },
  { days: 7, label: '7 天' },
  { days: 14, label: '14 天' },
  { days: 30, label: '30 天' },
];

/**
 * /workflow-engine/[id]/analytics
 *
 * Per-workflow analytics dashboard. Loads:
 *   - overview() composite (KPI strip + success-rate series + latency + top failing nodes + DLQ)
 *   - failureHeatmap() separately (large, only show on demand)
 *   - costTrend() separately (uses a different window — 30 days default)
 */
export default function WorkflowAnalyticsPage() {
  const router = useRouter();
  const params = useParams();
  const id = params.id as string;

  const [days, setDays] = useState(7);
  const [overview, setOverview] = useState<WfAnalyticsOverview | null>(null);
  const [heatmap, setHeatmap] = useState<WfFailureHeatmap | null>(null);
  const [cost, setCost] = useState<WfCostTrend | null>(null);
  const [wf, setWf] = useState<any>(null);

  const load = useCallback(() => {
    workflowEngineApi.get(id).then(setWf).catch(() => setWf(null));
    workflowEngineApi.analytics.overview(id, days).then(setOverview).catch(() => setOverview(null));
    workflowEngineApi.analytics.failureHeatmap(id, Math.min(days, 14)).then(setHeatmap).catch(() => setHeatmap(null));
    workflowEngineApi.analytics.costTrend(id, Math.max(days, 14)).then(setCost).catch(() => setCost(null));
  }, [id, days]);

  useEffect(() => { load(); }, [load]);

  const top = overview?.topFailingNodes ?? [];
  const dlq = overview?.dlq;

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1400px] mx-auto">
      <div className="flex items-center justify-between mb-4">
        <div className="min-w-0">
          <button
            onClick={() => router.push(`/workflow-engine/${id}`)}
            className="text-sm text-ink-500 hover:text-ink-900 mb-1"
          >
            ← 返回工作流
          </button>
          <h1 className="text-2xl font-semibold flex items-center gap-2 truncate">
            分析 · {wf?.name ?? '加载中…'}
          </h1>
          <p className="text-sm text-ink-500 mt-0.5">运行健康度 / 延迟 / 失败聚类 / 成本</p>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href={`/workflow-engine/${id}/alerts`}
            className="text-sm border border-ink-200 px-3 py-2 rounded hover:bg-cream-50"
          >
            告警规则
          </Link>
          <WindowPicker value={days} onChange={setDays} />
        </div>
      </div>

      <KpiStrip kpi={overview?.kpi ?? null} windowDays={days} loading={!overview} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-5">
        <SuccessRateChart data={overview?.success ?? null} />
        <LatencyPercentiles data={overview?.latency ?? null} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
        <div className="lg:col-span-2">
          <FailureHeatmap data={heatmap} />
        </div>
        <TopFailingNodes top={top} dlq={dlq} />
      </div>

      <div className="grid grid-cols-1 mt-4">
        <CostTrend data={cost} />
      </div>
    </div>
  );
}

function WindowPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-ink-200 bg-white overflow-hidden text-sm">
      {WINDOW_PRESETS.map((p) => (
        <button
          key={p.days}
          onClick={() => onChange(p.days)}
          className={value === p.days ? 'bg-claude-orange text-white px-3 py-1.5' : 'px-3 py-1.5 hover:bg-cream-50'}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function TopFailingNodes({
  top,
  dlq,
}: {
  top: WfTopFailingNode[];
  dlq: { open: number; resolved: number } | undefined;
}) {
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-ink-900">Top 失败节点</h3>
        {dlq && (
          <div className="text-[11px] text-ink-500">
            死信: <span className={dlq.open > 0 ? 'text-red-600 font-semibold' : ''}>{dlq.open}</span> 开 / {dlq.resolved} 已处理
          </div>
        )}
      </div>
      {top.length === 0 ? (
        <div className="text-sm text-emerald-600 mt-4 py-6 text-center">所选窗口内无失败 ✓</div>
      ) : (
        <ul className="mt-3 space-y-2">
          {top.map((n) => (
            <li key={n.nodeId} className="rounded-lg border border-ink-100 bg-cream-50/50 p-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs text-ink-700">{n.nodeId}</span>
                <span className="text-[11px] text-ink-500">{n.nodeType}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-3 text-xs">
                <span className="text-red-600 font-semibold">{n.failed} 次失败</span>
                <span className="text-ink-500">/ {n.total} 次执行</span>
                <span className="text-ink-700 font-semibold">{(n.failureRate * 100).toFixed(1)}%</span>
                <span className="ml-auto text-ink-400">avg {n.avgMs}ms</span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-cream-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-red-500"
                  style={{ width: `${Math.min(100, n.failureRate * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
