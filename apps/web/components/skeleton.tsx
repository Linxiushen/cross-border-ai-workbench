'use client';

/**
 * Skeleton —— 共享的占位骨架组件,统一 cream-200/300 + animate-pulse + claude-orange 触感。
 *
 * 与 (app)/loading.tsx(路由级 fallback)区分:
 *   - `loading.tsx` 是 next.js 路由切换时的初始白屏替代
 *   - 本模块是页面内、组件级、<Suspense>/dynamic 的局部占位
 *
 * 设计语言:
 *   - 圆角统一与 design token 对齐(rounded / rounded-lg / rounded-xl / rounded-2xl)
 *   - 颜色走 cream-200(浅) → cream-300(深),hover 不亮
 *   - 动效用 animate-pulse(框架原生,无额外 CSS)
 *   - 不接受任意 className,但提供 width/height props 控制尺寸,避免污染 token
 *
 * 用法:
 *   <Suspense fallback={<TableSkeleton rows={5} />}>
 *     <DataTable />
 *   </Suspense>
 *
 *   const Heavy = dynamic(() => import('./heavy'), {
 *     ssr: false,
 *     loading: () => <CanvasSkeleton label="加载画布…" />,
 *   });
 */

import React from 'react';

// ─── 1. 基础 Block —— 最小可拼装单元 ──────────────────────────
export function SkeletonBlock({
  className = '',
  w,
  h,
  rounded = 'md',
}: {
  className?: string;
  w?: string | number;
  h?: string | number;
  rounded?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'full';
}) {
  const roundedClass = {
    sm: 'rounded',
    md: 'rounded-md',
    lg: 'rounded-lg',
    xl: 'rounded-xl',
    '2xl': 'rounded-2xl',
    full: 'rounded-full',
  }[rounded];
  const style: React.CSSProperties = {};
  if (w !== undefined) style.width = typeof w === 'number' ? `${w}px` : w;
  if (h !== undefined) style.height = typeof h === 'number' ? `${h}px` : h;
  return (
    <div
      style={style}
      className={`bg-cream-200 ${roundedClass} ${className}`}
      aria-hidden
    />
  );
}

// ─── 2. 行级骨架(列表项 / 表格行) ────────────────────────────
export function SkeletonRow({ cols = 4 }: { cols?: number }) {
  return (
    <div className="flex items-center gap-3 py-3 border-b border-cream-200 last:border-0">
      {Array.from({ length: cols }).map((_, i) => (
        <SkeletonBlock key={i} h={14} className={i === 0 ? 'w-1/4' : 'flex-1'} />
      ))}
    </div>
  );
}

// ─── 3. 卡片骨架 —— 用于 dashboard / 列表里的 statcard ─────────
export function SkeletonCard({ lines = 2 }: { lines?: number }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 animate-pulse">
      <SkeletonBlock w={88} h={10} rounded="sm" />
      <div className="mt-3 space-y-2">
        <SkeletonBlock h={22} className="w-2/3" />
        {Array.from({ length: Math.max(0, lines - 1) }).map((_, i) => (
          <SkeletonBlock key={i} h={12} className="w-1/2" />
        ))}
      </div>
    </div>
  );
}

// ─── 4. 表格骨架 ─────────────────────────────────────────────
export function TableSkeleton({
  rows = 6,
  cols = 5,
}: {
  rows?: number;
  cols?: number;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5 animate-pulse">
      {/* 表头 */}
      <div className="flex items-center gap-3 pb-3 border-b border-cream-300">
        {Array.from({ length: cols }).map((_, i) => (
          <SkeletonBlock
            key={i}
            h={10}
            rounded="sm"
            className={i === 0 ? 'w-1/5' : 'flex-1'}
          />
        ))}
      </div>
      {/* 行 */}
      {Array.from({ length: rows }).map((_, i) => (
        <SkeletonRow key={i} cols={cols} />
      ))}
    </div>
  );
}

// ─── 5. 网格骨架(grid 卡片) ────────────────────────────────────
export function GridSkeleton({
  count = 6,
  cols = 3,
}: {
  count?: number;
  cols?: 2 | 3 | 4;
}) {
  const colsClass = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4' }[cols];
  return (
    <div className={`grid grid-cols-1 ${colsClass} gap-4`}>
      {Array.from({ length: count }).map((_, i) => (
        <SkeletonCard key={i} />
      ))}
    </div>
  );
}

// ─── 6. 重 hero 大占位 —— 用于 chart / canvas / 大图区 ────────
export function HeroSkeleton({
  height = 260,
  label,
}: {
  height?: number;
  label?: string;
}) {
  return (
    <div
      className="relative bg-white border border-cream-400 rounded-2xl overflow-hidden animate-pulse"
      style={{ height }}
      role="status"
      aria-live="polite"
    >
      <div className="absolute inset-0 bg-gradient-to-br from-cream-200/80 via-cream-100 to-cream-200/80" />
      {label && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
            <span className="w-1 h-1 bg-claude-orange rounded-full animate-pulse" />
            {label}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── 7. 画布骨架 —— 用于 @xyflow/react canvas 的 dynamic loading ──
export function CanvasSkeleton({
  label = '加载画布…',
  height = 560,
}: {
  label?: string;
  height?: number;
}) {
  return (
    <div
      className="relative bg-cream-50 border border-cream-400 rounded-2xl overflow-hidden"
      style={{ height }}
      role="status"
      aria-live="polite"
    >
      {/* 网格背景 —— 仿 react-flow 的 dot 背景 */}
      <div
        className="absolute inset-0 opacity-50"
        style={{
          backgroundImage:
            'radial-gradient(circle at 1px 1px, #D6CBB6 1px, transparent 0)',
          backgroundSize: '16px 16px',
        }}
        aria-hidden
      />
      {/* 占位节点(3 个) */}
      <div className="absolute inset-0 flex items-center justify-center gap-10 px-10 pointer-events-none animate-pulse">
        <div className="w-44 h-24 bg-white border border-cream-400 rounded-xl shadow-soft" />
        <div className="hidden md:block w-12 h-px bg-cream-400" />
        <div className="hidden md:block w-44 h-24 bg-white border border-cream-400 rounded-xl shadow-soft" />
        <div className="hidden lg:block w-12 h-px bg-cream-400" />
        <div className="hidden lg:block w-44 h-24 bg-white border border-cream-400 rounded-xl shadow-soft" />
      </div>
      {/* 顶部 toolbar 占位 */}
      <div className="absolute top-3 left-3 flex gap-2 pointer-events-none">
        <SkeletonBlock w={64} h={28} rounded="md" />
        <SkeletonBlock w={64} h={28} rounded="md" />
      </div>
      {/* 右下 mini-map 占位 */}
      <div className="absolute bottom-3 right-3 pointer-events-none">
        <SkeletonBlock w={120} h={80} rounded="md" />
      </div>
      {/* 中央 label */}
      <div className="absolute inset-x-0 bottom-6 flex justify-center pointer-events-none">
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/80 backdrop-blur-sm border border-cream-400 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium shadow-soft">
          <span className="w-1 h-1 bg-claude-orange rounded-full animate-pulse" />
          {label}
        </div>
      </div>
    </div>
  );
}

// ─── 8. Chart 骨架 —— 用于 recharts dynamic loading ──────────────
export function ChartSkeleton({
  height = 260,
  label = '加载图表…',
}: {
  height?: number;
  label?: string;
}) {
  return (
    <div
      className="relative bg-white border border-cream-400 rounded-2xl p-5 overflow-hidden"
      style={{ height }}
      role="status"
      aria-live="polite"
    >
      {/* y 轴刻度 */}
      <div className="absolute left-3 top-5 bottom-10 w-6 flex flex-col justify-between">
        {Array.from({ length: 5 }).map((_, i) => (
          <SkeletonBlock key={i} w={22} h={8} rounded="sm" />
        ))}
      </div>
      {/* 柱形占位 */}
      <div className="absolute left-12 right-5 bottom-10 top-8 flex items-end gap-1.5 animate-pulse">
        {Array.from({ length: 12 }).map((_, i) => {
          const h = 30 + ((i * 17) % 60);
          return (
            <div
              key={i}
              className="flex-1 bg-gradient-to-t from-cream-300 to-cream-200 rounded-sm"
              style={{ height: `${h}%` }}
            />
          );
        })}
      </div>
      {/* x 轴刻度 */}
      <div className="absolute left-12 right-5 bottom-3 flex justify-between">
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonBlock key={i} w={28} h={8} rounded="sm" />
        ))}
      </div>
      {/* label */}
      <div className="absolute top-3 left-5 inline-flex items-center gap-2 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
        <span className="w-1 h-1 bg-claude-orange rounded-full animate-pulse" />
        {label}
      </div>
    </div>
  );
}

// ─── 8b. BarChartSkeleton —— 柱形图专用,与 ChartSkeleton 一致但显式命名 ──
// 给 dynamic-import 的柱形图(amazon/settings/analytics)用。
export function BarChartSkeleton({
  height = 240,
  label = '加载柱形图…',
}: {
  height?: number;
  label?: string;
}) {
  return <ChartSkeleton height={height} label={label} />;
}

// ─── 8c. LineChartSkeleton —— 折线/面积图专用 ──────────────────────
// 用 SVG 折线轨迹替代柱形,匹配 LineChart/AreaChart 的视觉重心。
export function LineChartSkeleton({
  height = 260,
  label = '加载折线图…',
}: {
  height?: number;
  label?: string;
}) {
  // 简单 polyline 点 —— 折线占位
  const points = '0,70 12,55 24,62 36,40 48,48 60,30 72,38 84,22 96,28 100,18';
  return (
    <div
      className="relative bg-white border border-cream-400 rounded-2xl p-5 overflow-hidden"
      style={{ height }}
      role="status"
      aria-live="polite"
    >
      {/* y 轴刻度 */}
      <div className="absolute left-3 top-8 bottom-10 w-6 flex flex-col justify-between">
        {Array.from({ length: 5 }).map((_, i) => (
          <SkeletonBlock key={i} w={22} h={8} rounded="sm" />
        ))}
      </div>
      {/* 折线 svg */}
      <div className="absolute left-12 right-5 top-8 bottom-10 animate-pulse">
        <svg
          viewBox="0 0 100 80"
          preserveAspectRatio="none"
          className="w-full h-full"
          aria-hidden
        >
          {/* 网格线 */}
          {[20, 40, 60].map((y) => (
            <line key={y} x1="0" y1={y} x2="100" y2={y} stroke="#E8DFCB" strokeWidth="0.3" />
          ))}
          {/* 折线 */}
          <polyline
            points={points}
            fill="none"
            stroke="#D6CBB6"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* 面积填充 */}
          <polygon
            points={`${points} 100,80 0,80`}
            fill="url(#cream-gradient)"
            opacity="0.6"
          />
          <defs>
            <linearGradient id="cream-gradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#E8DFCB" stopOpacity="0.8" />
              <stop offset="100%" stopColor="#E8DFCB" stopOpacity="0.1" />
            </linearGradient>
          </defs>
        </svg>
      </div>
      {/* x 轴刻度 */}
      <div className="absolute left-12 right-5 bottom-3 flex justify-between">
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonBlock key={i} w={28} h={8} rounded="sm" />
        ))}
      </div>
      {/* label */}
      <div className="absolute top-3 left-5 inline-flex items-center gap-2 text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
        <span className="w-1 h-1 bg-claude-orange rounded-full animate-pulse" />
        {label}
      </div>
    </div>
  );
}

// ─── 8d. KpiStripSkeleton —— KPI 条占位(workflow-engine analytics 顶部) ──
// 与 SkeletonKpiStrip(ui/skeleton) 不同:本组件用 cream 调色板,匹配
// CanvasSkeleton/ChartSkeleton 的视觉密度,作为页面级 dynamic 占位。
export function KpiStripSkeleton({
  count = 4,
  className = '',
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`grid grid-cols-2 md:grid-cols-4 gap-4 ${className}`}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="bg-white border border-cream-400 rounded-2xl p-4 animate-pulse"
        >
          <SkeletonBlock w={72} h={10} rounded="sm" />
          <SkeletonBlock h={24} className="mt-3 w-2/3" />
          <div className="mt-2 flex items-center gap-1.5">
            <span className="w-1 h-1 bg-claude-orange/70 rounded-full" />
            <SkeletonBlock w={48} h={8} rounded="sm" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── 9. 文字段落骨架 ────────────────────────────────────────────
export function TextLinesSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-2 animate-pulse">
      {Array.from({ length: lines }).map((_, i) => (
        <SkeletonBlock
          key={i}
          h={12}
          className={i === lines - 1 ? 'w-2/3' : 'w-full'}
        />
      ))}
    </div>
  );
}

// ─── 10. 列表骨架 —— 左侧导航列(对话/run 列表用) ─────────────────
export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden animate-pulse">
      <div className="px-4 py-3 border-b border-cream-200">
        <SkeletonBlock w={56} h={10} rounded="sm" />
      </div>
      <div className="divide-y divide-cream-100">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="px-4 py-3">
            <SkeletonBlock h={12} className="w-3/4" />
            <div className="mt-2 flex items-center justify-between">
              <SkeletonBlock w={40} h={8} rounded="sm" />
              <SkeletonBlock w={70} h={8} rounded="sm" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── 11. Tab body 骨架 ───────────────────────────────────────────
export function TabBodySkeleton() {
  return (
    <div className="space-y-4">
      <GridSkeleton count={4} cols={4} />
      <TableSkeleton rows={5} cols={5} />
    </div>
  );
}

// ─── 12. 详情页骨架(标题 + 子标题 + body) ─────────────────────────
export function DetailSkeleton() {
  return (
    <div className="animate-pulse space-y-5">
      <div>
        <SkeletonBlock w={140} h={10} rounded="sm" />
        <SkeletonBlock h={26} className="mt-3 w-2/3" />
        <SkeletonBlock h={12} className="mt-2 w-1/2" />
      </div>
      <GridSkeleton count={3} cols={3} />
      <TableSkeleton rows={5} cols={4} />
    </div>
  );
}
