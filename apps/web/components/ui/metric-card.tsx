import type React from 'react';
import { cn } from '@/lib/cn';

type MetricTone = 'default' | 'warning';
type DeltaIntent = 'increase-positive' | 'increase-negative';

export function MetricGrid({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
  return (
    <section
      {...props}
      className={cn('grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4', className)}
    />
  );
}

export function MetricCard({
  label,
  value,
  supporting,
  delta,
  deltaIntent = 'increase-negative',
  tone = 'default',
  loading = false,
  className,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  supporting?: React.ReactNode;
  delta?: number | null;
  deltaIntent?: DeltaIntent;
  tone?: MetricTone;
  loading?: boolean;
  className?: string;
}) {
  const deltaUp = delta != null && delta > 0;
  const deltaDown = delta != null && delta < 0;
  const deltaPositive =
    (deltaUp && deltaIntent === 'increase-positive') ||
    (deltaDown && deltaIntent === 'increase-negative');

  return (
    <div
      aria-busy={loading}
      className={cn(
        'h-full rounded-2xl border bg-white p-4 transition-shadow hover:shadow-soft',
        tone === 'warning' ? 'border-amber-300/70' : 'border-cream-400/60',
        className,
      )}
    >
      <div className="text-[10px] font-medium uppercase tracking-eyebrow text-ink-400">
        {label}
      </div>
      <div className="mt-1.5 font-serif text-2xl tabular-nums tracking-tightish text-ink-900">
        {loading ? (
          <>
            <span aria-hidden className="inline-block h-6 w-16 animate-pulse rounded bg-cream-200" />
            <span className="sr-only">加载中</span>
          </>
        ) : (
          value
        )}
      </div>
      <div className="mt-1 flex min-h-[18px] min-w-0 items-center gap-1.5 text-[11px]">
        {delta != null && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-medium',
              delta === 0
                ? 'bg-cream-100 text-ink-500'
                : deltaPositive
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-red-50 text-red-700',
            )}
          >
            {deltaUp ? '↑' : deltaDown ? '↓' : '·'} {Math.abs(delta).toFixed(0)}%
          </span>
        )}
        {supporting !== undefined && supporting !== null && (
          <div className="min-w-0 truncate text-ink-500">{supporting}</div>
        )}
      </div>
    </div>
  );
}
