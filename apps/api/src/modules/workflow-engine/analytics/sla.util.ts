/**
 * SLA / percentile helpers for Workflow Analytics.
 *
 * The analytics service computes p50/p95 latency, success rate and "SLA burn" —
 * how much of the rolling error budget has been consumed in the look-back window.
 *
 * These helpers are deliberately allocation-light and side-effect-free so they
 * can run inline on every analytics request without hammering the DB (we pull
 * raw step durations once with $queryRaw and reduce in JS).
 */

/** Compute an arbitrary percentile (0..1) on an unsorted numeric array. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  if (p <= 0) return values[0];
  if (p >= 1) return values[values.length - 1];
  const sorted = [...values].sort((a, b) => a - b);
  // Nearest-rank percentile (matches PG's PERCENTILE_DISC).
  const rank = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1));
  return sorted[rank];
}

export function p50(values: number[]): number { return percentile(values, 0.5); }
export function p95(values: number[]): number { return percentile(values, 0.95); }
export function p99(values: number[]): number { return percentile(values, 0.99); }

export interface SlaBurn {
  /** Total runs in window */
  total: number;
  /** Failed runs in window (failed | timeout | canceled) */
  failed: number;
  /** Error budget for window — defaults to (1 - targetSuccessRate) * total */
  errorBudget: number;
  /** Errors as fraction of budget (1.0 = budget fully consumed). >1 = over budget. */
  burnRatio: number;
  /** Target success rate fed in (e.g. 0.99 = 99% SLO) */
  targetSuccessRate: number;
  /** Status label for UI: ok | warn | over */
  status: 'ok' | 'warn' | 'over';
}

/**
 * Compute SLO burn given totals.
 *
 * - `targetSuccessRate=0.99` → 1% of runs are allowed to fail before we trip the SLO.
 * - When `total < 10` we mark burnRatio=0 and status='ok' (too few runs to score).
 */
export function slaBurn(
  total: number,
  failed: number,
  targetSuccessRate = 0.99,
): SlaBurn {
  const minSample = 10;
  const errorBudget = Math.max(1, Math.round(total * (1 - targetSuccessRate)));
  if (total < minSample) {
    return { total, failed, errorBudget, burnRatio: 0, targetSuccessRate, status: 'ok' };
  }
  const burnRatio = failed / errorBudget;
  const status: SlaBurn['status'] = burnRatio >= 1 ? 'over' : burnRatio >= 0.5 ? 'warn' : 'ok';
  return { total, failed, errorBudget, burnRatio: Number(burnRatio.toFixed(2)), targetSuccessRate, status };
}

/**
 * Bucket helpers — used by the latency-percentiles + failure-heatmap endpoints.
 * Bucketing is performed in JS (small-N) so we can avoid extra DB indices.
 */
export interface TimeBucket {
  /** ISO timestamp of the bucket start */
  bucket: string;
  /** Bucket size in seconds (3600 = hour, 86400 = day) */
  sizeSec: number;
}

export function bucketStart(d: Date, sizeSec: number): Date {
  const ms = sizeSec * 1000;
  return new Date(Math.floor(d.getTime() / ms) * ms);
}

/**
 * Pick a sensible bucket size given a window in days.
 * - <=1 day → hourly (24 points)
 * - <=7 days → 6h (28 points)
 * - else → daily
 */
export function pickBucketSec(days: number): number {
  if (days <= 1) return 3600;          // 1h
  if (days <= 7) return 6 * 3600;      // 6h
  if (days <= 30) return 86400;        // 1d
  return 86400;
}

/** Compute mean of a numeric array. */
export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

/** Safe round to n decimals */
export function round(v: number, n = 2): number {
  const m = Math.pow(10, n);
  return Math.round(v * m) / m;
}
