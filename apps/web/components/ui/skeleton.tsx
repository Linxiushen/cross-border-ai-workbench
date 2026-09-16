'use client';

import React from 'react';

/**
 * Skeleton 原语 —— rounded-md bg-ink-100 animate-pulse 为底,组合出页面常用的占位形态。
 *
 * 与 components/skeleton.tsx (cream 调色板, Suspense fallback 用) 区分:
 *   - 本模块是新的 ui 层共享原语,默认 ink-100,接受 className 透传,SSR-safe。
 *   - 老的 cream 风 Skeleton 仍可用于路由级和 dynamic loading 占位,不强制迁移。
 *
 * `animate-pulse` 在 prefers-reduced-motion 下自动停止(见 globals.css)。
 */

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export interface SkeletonProps {
  className?: string;
  pulse?: boolean;
}

export function Skeleton({ className, pulse = true }: SkeletonProps) {
  return (
    <div
      aria-hidden
      className={cx(
        'rounded-md bg-ink-100',
        pulse && 'animate-pulse motion-reduce:animate-none',
        className,
      )}
    />
  );
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cx('space-y-2', className)} role="status" aria-label="加载中">
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton
          key={i}
          className={cx('h-3', i === lines - 1 ? 'w-[70%]' : 'w-full')}
        />
      ))}
    </div>
  );
}

export function SkeletonCard({ className }: { className?: string }) {
  return (
    <div
      role="status"
      aria-label="加载中"
      className={cx(
        'rounded-2xl border border-ink-100 bg-white p-4 space-y-3',
        className,
      )}
    >
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
      <div className="flex items-center gap-1.5 pt-1">
        <Skeleton className="h-1.5 w-1.5 rounded-full" />
        <Skeleton className="h-1.5 w-1.5 rounded-full" />
        <Skeleton className="h-1.5 w-1.5 rounded-full" />
      </div>
    </div>
  );
}

export function SkeletonTable({
  rows = 5,
  cols = 4,
  className,
}: {
  rows?: number;
  cols?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-label="加载中"
      className={cx('rounded-2xl border border-ink-100 bg-white p-4', className)}
    >
      <div className="flex items-center gap-3 pb-3 border-b border-ink-100">
        {Array.from({ length: cols }).map((_, i) => (
          <Skeleton key={i} className={cx('h-3 bg-cream-100', i === 0 ? 'w-1/5' : 'flex-1')} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-center gap-3 py-3 border-b border-ink-100/60 last:border-0">
          {Array.from({ length: cols }).map((_, c) => (
            <Skeleton key={c} className={cx('h-4 bg-cream-100', c === 0 ? 'w-1/5' : 'flex-1')} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonKpiStrip({
  count = 4,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-label="加载中"
      className={cx('grid grid-cols-2 md:grid-cols-4 gap-4', className)}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-2xl border border-ink-100 bg-white p-4 space-y-3">
          <Skeleton className="h-2.5 w-1/3" />
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-2 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonChart({
  height = 240,
  className,
}: {
  height?: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-label="加载图表"
      className={cx(
        'relative rounded-2xl border border-ink-100 bg-white p-4 overflow-hidden',
        className,
      )}
      style={{ height }}
    >
      <Skeleton className="h-3 w-1/4 mb-3" pulse={false} />
      <div className="absolute inset-x-4 bottom-4 top-10 flex items-end gap-1.5">
        {Array.from({ length: 14 }).map((_, i) => {
          const h = 25 + ((i * 23) % 65);
          return (
            <div
              key={i}
              className="flex-1 bg-ink-100 rounded-sm animate-pulse motion-reduce:animate-none"
              style={{ height: `${h}%`, animationDelay: `${i * 60}ms` }}
            />
          );
        })}
      </div>
    </div>
  );
}
