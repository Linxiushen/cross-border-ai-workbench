'use client';

/**
 * DynamicChartFallback —— next/dynamic loading fallback 组件集合
 *
 * 用途
 *   Stream B 把 4 个 recharts 重路由(/amazon, /settings/analytics,
 *   /settings/admin, /workflow-engine/[id]/analytics)拆成 next/dynamic
 *   时,本模块提供它们的 loading 占位,保持视觉连续 + 防止 layout shift。
 *
 * 设计原则
 *   1. 高度参数化(height)与真实 ResponsiveContainer height 对齐;
 *   2. 多 chart 区块时,用 DynamicChartFallback 一次性渲染常见组合
 *      (KPI 条 + 主图 + 副图),避免业务层重复拼装;
 *   3. 颜色严格走 cream-/ink-/claude-orange token,与 components/skeleton.tsx
 *      已有的 ChartSkeleton/CanvasSkeleton 一致。
 *   4. 所有原语都 re-export 自 components/skeleton.tsx —— Stream B 既可以
 *      从 '@/components/skeletons/chart-skeleton' 拿组合 fallback,也可以
 *      从 '@/components/skeleton' 拿单个 skeleton,二选一,不双源。
 *
 * 示例
 *   const AmazonCharts = dynamic(() => import('./amazon-charts'), {
 *     ssr: false,
 *     loading: () => <DynamicChartFallback variant="dashboard" />,
 *   });
 */

import React from 'react';
import {
  BarChartSkeleton,
  ChartSkeleton,
  KpiStripSkeleton,
  LineChartSkeleton,
} from '@/components/skeleton';

// re-export 原语,Stream B 可以直接从本文件按需拿
export { BarChartSkeleton, ChartSkeleton, KpiStripSkeleton, LineChartSkeleton };

// ─── DynamicChartFallback —— 组合 fallback ────────────────────────
//
// variant 说明:
//   - 'single'    : 单图占位(recharts 详情面板)
//   - 'dashboard' : KPI 条 + 2 图(amazon/settings/analytics 顶层)
//   - 'cost'      : KPI 条 + 1 大面积图(settings/admin cost tab)
//   - 'analytics' : 4 KPI + 折线 + 柱形 + 副图(workflow-engine analytics)
export type DynamicChartFallbackVariant =
  | 'single'
  | 'dashboard'
  | 'cost'
  | 'analytics';

export interface DynamicChartFallbackProps {
  variant?: DynamicChartFallbackVariant;
  height?: number;
  label?: string;
}

export function DynamicChartFallback({
  variant = 'single',
  height,
  label,
}: DynamicChartFallbackProps) {
  if (variant === 'single') {
    return <ChartSkeleton height={height ?? 260} label={label ?? '加载图表…'} />;
  }

  if (variant === 'dashboard') {
    return (
      <div className="space-y-4">
        <KpiStripSkeleton count={4} />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <LineChartSkeleton height={height ?? 240} label={label ?? '加载趋势…'} />
          <BarChartSkeleton height={height ?? 240} label="加载分布…" />
        </div>
      </div>
    );
  }

  if (variant === 'cost') {
    return (
      <div className="space-y-4">
        <KpiStripSkeleton count={4} />
        <LineChartSkeleton height={height ?? 340} label={label ?? '加载成本曲线…'} />
      </div>
    );
  }

  // analytics —— workflow-engine/[id]/analytics 的密度
  return (
    <div className="space-y-4">
      <KpiStripSkeleton count={4} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <LineChartSkeleton height={height ?? 260} label="加载成功率…" />
        <LineChartSkeleton height={height ?? 260} label="加载延迟分位…" />
      </div>
      <BarChartSkeleton height={height ?? 220} label={label ?? '加载成本趋势…'} />
    </div>
  );
}
