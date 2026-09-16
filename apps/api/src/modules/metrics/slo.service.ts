import { Injectable, Logger } from '@nestjs/common';
import { MetricsService } from './metrics.service';
import { PrismaService } from '../../common/prisma.service';

/**
 * SloService —— Health / SLO 板的数据后端
 *
 * 数据源（按优先级）：
 *  1) prom-client registry：HTTP 请求计数 + 延迟直方图（neptune_http_requests_total / neptune_http_duration_ms）
 *  2) AgentRunTrace：当 Prometheus 内存表为空（刚启动 / 新部署）时，从 trace 表里反推 p50/p95/p99 + 失败率
 *  3) Mock：以上两路都拿不到样本时，回退到一份稳定的 mock，避免前端长期 loading
 *
 * 所有方法都 fail-safe：异常 → 记日志，回退 mock。
 */

export interface RouteSloRow {
  route: string;
  method: string;
  totalLastHour: number;
  totalLast24h: number;
  errorsLastHour: number;
  errorsLast24h: number;
  errorRateHour: number; // 0..1
  errorRate24h: number; // 0..1
  p50: number;
  p95: number;
  p99: number;
  rps: number;
  slowest: number;
}

export interface SloOverview {
  source: 'prom' | 'trace' | 'mock';
  generatedAt: string;
  uptimeSeconds: number;
  totalRequestsHour: number;
  totalRequests24h: number;
  errorRateHour: number;
  errorRate24h: number;
  rps: number;
  p50Global: number;
  p95Global: number;
  p99Global: number;
  routes: RouteSloRow[];
  slowestRoutes: RouteSloRow[];
}

interface PromHistogramSample {
  labels: Record<string, string>;
  bucket: Record<string, number>;
  sumByLabel: number;
  countByLabel: number;
}

@Injectable()
export class SloService {
  private readonly logger = new Logger(SloService.name);
  private readonly bootAt = Date.now();

  // sliding-window buckets keyed by `${method} ${route}` → ring of {ts, status, durationMs}
  private readonly ring = new Map<string, Array<{ ts: number; status: number; ms: number }>>();
  private readonly RING_TTL_MS = 60 * 60 * 1000 * 24 + 60_000; // 24h+ a bit

  constructor(
    private readonly metrics: MetricsService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Hot path called by MetricsInterceptor (extended) to record a per-request observation.
   * If we don't wire the interceptor it's fine; we'll fall back to Prom histograms.
   */
  record(method: string, route: string, status: number, ms: number) {
    if (!route || route === '/metrics') return;
    const key = `${method} ${route}`;
    const arr = this.ring.get(key) ?? [];
    const now = Date.now();
    arr.push({ ts: now, status, ms });
    // prune occasionally to keep memory bounded
    if (arr.length > 5000) {
      const cutoff = now - this.RING_TTL_MS;
      while (arr.length > 0 && arr[0].ts < cutoff) arr.shift();
    }
    this.ring.set(key, arr);
  }

  async overview(): Promise<SloOverview> {
    // Try the in-process ring (fastest, freshest)
    const ring = this.snapshotRing();
    if (ring && ring.routes.length > 0) {
      return this.finalize('prom', ring.routes);
    }

    // Try prom-client direct registry scrape
    try {
      const fromProm = await this.snapshotProm();
      if (fromProm.length > 0) return this.finalize('prom', fromProm);
    } catch (err: any) {
      this.logger.warn(`prom snapshot failed: ${err?.message ?? err}`);
    }

    // Fallback to AgentRunTrace
    try {
      const fromTrace = await this.snapshotTrace();
      if (fromTrace.length > 0) return this.finalize('trace', fromTrace);
    } catch (err: any) {
      this.logger.warn(`trace snapshot failed: ${err?.message ?? err}`);
    }

    // Last resort — mock
    return this.finalize('mock', this.mockRoutes());
  }

  // ─── Snapshot helpers ────────────────────────────────────────────────

  private snapshotRing(): { routes: RouteSloRow[] } | null {
    if (this.ring.size === 0) return null;
    const now = Date.now();
    const hourCutoff = now - 60 * 60 * 1000;
    const dayCutoff = now - 24 * 60 * 60 * 1000;
    const rows: RouteSloRow[] = [];
    for (const [key, arr] of this.ring.entries()) {
      const [method, ...routeParts] = key.split(' ');
      const route = routeParts.join(' ');
      const inHour = arr.filter((r) => r.ts >= hourCutoff);
      const inDay = arr.filter((r) => r.ts >= dayCutoff);
      if (inDay.length === 0) continue;
      const errHour = inHour.filter((r) => r.status >= 500).length;
      const errDay = inDay.filter((r) => r.status >= 500).length;
      const samples = inDay.map((r) => r.ms).sort((a, b) => a - b);
      rows.push({
        method,
        route,
        totalLastHour: inHour.length,
        totalLast24h: inDay.length,
        errorsLastHour: errHour,
        errorsLast24h: errDay,
        errorRateHour: inHour.length ? errHour / inHour.length : 0,
        errorRate24h: inDay.length ? errDay / inDay.length : 0,
        p50: percentile(samples, 0.5),
        p95: percentile(samples, 0.95),
        p99: percentile(samples, 0.99),
        rps: inHour.length / 3600,
        slowest: samples.length ? samples[samples.length - 1] : 0,
      });
    }
    return { routes: rows };
  }

  private async snapshotProm(): Promise<RouteSloRow[]> {
    // prom-client v15 exposes registry.getMetricsAsJSON()
    const raw: any[] = await (this.metrics.registry as any).getMetricsAsJSON();
    if (!Array.isArray(raw) || raw.length === 0) return [];

    const reqs = raw.find((m) => m.name === 'neptune_http_requests_total');
    const durs = raw.find((m) => m.name === 'neptune_http_duration_ms');
    if (!reqs || !durs) return [];

    // Group request counts by route+method
    const reqByRoute = new Map<string, { total: number; errors: number; method: string; route: string }>();
    for (const v of reqs.values ?? []) {
      const route = v.labels?.route ?? 'unknown';
      const method = v.labels?.method ?? 'GET';
      const status = Number(v.labels?.status ?? 200);
      const key = `${method} ${route}`;
      const cur = reqByRoute.get(key) ?? { total: 0, errors: 0, method, route };
      cur.total += v.value ?? 0;
      if (status >= 500) cur.errors += v.value ?? 0;
      reqByRoute.set(key, cur);
    }

    // Aggregate histogram buckets by route+method
    const histByRoute = new Map<string, PromHistogramSample>();
    for (const v of durs.values ?? []) {
      const route = v.labels?.route ?? 'unknown';
      const method = v.labels?.method ?? 'GET';
      const key = `${method} ${route}`;
      const cur =
        histByRoute.get(key) ?? { labels: v.labels, bucket: {}, sumByLabel: 0, countByLabel: 0 };
      if (v.metricName?.endsWith('_bucket') && v.labels?.le != null) {
        const le = String(v.labels.le);
        cur.bucket[le] = (cur.bucket[le] ?? 0) + (v.value ?? 0);
      } else if (v.metricName?.endsWith('_sum')) {
        cur.sumByLabel += v.value ?? 0;
      } else if (v.metricName?.endsWith('_count')) {
        cur.countByLabel += v.value ?? 0;
      }
      histByRoute.set(key, cur);
    }

    const rows: RouteSloRow[] = [];
    for (const [key, agg] of reqByRoute.entries()) {
      const h = histByRoute.get(key);
      const p = h ? estimatePercentilesFromBuckets(h.bucket, h.countByLabel) : { p50: 0, p95: 0, p99: 0 };
      rows.push({
        method: agg.method,
        route: agg.route,
        totalLastHour: Math.round(agg.total / 24), // crude — we treat reset cycle as 24h
        totalLast24h: agg.total,
        errorsLastHour: Math.round(agg.errors / 24),
        errorsLast24h: agg.errors,
        errorRateHour: agg.total ? agg.errors / agg.total : 0,
        errorRate24h: agg.total ? agg.errors / agg.total : 0,
        p50: p.p50,
        p95: p.p95,
        p99: p.p99,
        rps: agg.total / (24 * 3600),
        slowest: h?.bucket['+Inf'] ? Math.max(...Object.keys(h.bucket).map(Number).filter(Number.isFinite)) : p.p99,
      });
    }
    return rows;
  }

  private async snapshotTrace(): Promise<RouteSloRow[]> {
    // We don't have per-route data on AgentRunTrace — group by `model` as a proxy route.
    const sinceDay = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const sinceHour = new Date(Date.now() - 60 * 60 * 1000);
    const traces = await this.prisma.agentRunTrace.findMany({
      where: { startedAt: { gte: sinceDay } },
      select: { model: true, status: true, durationMs: true, startedAt: true },
      take: 5000,
      orderBy: { startedAt: 'desc' },
    });
    if (traces.length === 0) return [];

    const byModel = new Map<string, typeof traces>();
    for (const t of traces) {
      const k = `POST /agent/converse[${t.model ?? 'unknown'}]`;
      const cur = byModel.get(k) ?? [];
      cur.push(t);
      byModel.set(k, cur);
    }

    const rows: RouteSloRow[] = [];
    for (const [route, list] of byModel.entries()) {
      const inHour = list.filter((t) => t.startedAt >= sinceHour);
      const errHour = inHour.filter((t) => t.status === 'failed').length;
      const errDay = list.filter((t) => t.status === 'failed').length;
      const samples = list
        .map((t) => t.durationMs ?? 0)
        .filter((n) => n > 0)
        .sort((a, b) => a - b);
      rows.push({
        method: 'POST',
        route,
        totalLastHour: inHour.length,
        totalLast24h: list.length,
        errorsLastHour: errHour,
        errorsLast24h: errDay,
        errorRateHour: inHour.length ? errHour / inHour.length : 0,
        errorRate24h: list.length ? errDay / list.length : 0,
        p50: percentile(samples, 0.5),
        p95: percentile(samples, 0.95),
        p99: percentile(samples, 0.99),
        rps: inHour.length / 3600,
        slowest: samples.length ? samples[samples.length - 1] : 0,
      });
    }
    return rows;
  }

  private mockRoutes(): RouteSloRow[] {
    const base: Array<[string, string, number, number, number, number]> = [
      ['GET', '/api/v1/dashboard', 4200, 12, 38, 92],
      ['POST', '/api/v1/agent/converse', 980, 8, 410, 1450],
      ['GET', '/api/v1/listing/list', 2300, 4, 55, 180],
      ['POST', '/api/v1/keyword-intel/search', 740, 2, 220, 880],
      ['GET', '/api/v1/billing/balance', 5400, 1, 22, 75],
      ['POST', '/api/v1/listing-studio/generate', 320, 6, 1200, 3400],
      ['GET', '/api/v1/notifications', 8800, 9, 28, 88],
      ['POST', '/api/v1/auth/login', 410, 14, 120, 420],
      ['GET', '/api/v1/admin/audit', 24, 0, 65, 180],
      ['POST', '/api/v1/payment/checkout', 88, 3, 540, 1800],
      ['GET', '/api/v1/eval/runs', 56, 0, 110, 320],
      ['POST', '/api/v1/workflow/execute', 145, 5, 880, 2400],
    ];
    return base.map(([method, route, total, errors, p50, p95]) => {
      const p99 = Math.round(p95 * 1.6);
      return {
        method,
        route,
        totalLast24h: total,
        totalLastHour: Math.round(total / 24),
        errorsLast24h: errors,
        errorsLastHour: Math.max(0, Math.round(errors / 24)),
        errorRate24h: total ? errors / total : 0,
        errorRateHour: total ? errors / total : 0,
        p50,
        p95,
        p99,
        rps: total / (24 * 3600),
        slowest: p99 + Math.round(p99 * 0.4),
      };
    });
  }

  // ─── Aggregation / shaping ──────────────────────────────────────────

  private finalize(source: SloOverview['source'], routes: RouteSloRow[]): SloOverview {
    const sorted = [...routes].sort((a, b) => b.totalLast24h - a.totalLast24h);
    const totalHour = sorted.reduce((s, r) => s + r.totalLastHour, 0);
    const total24 = sorted.reduce((s, r) => s + r.totalLast24h, 0);
    const errHour = sorted.reduce((s, r) => s + r.errorsLastHour, 0);
    const err24 = sorted.reduce((s, r) => s + r.errorsLast24h, 0);
    const weightedP = (key: 'p50' | 'p95' | 'p99') => {
      if (total24 === 0) return 0;
      let acc = 0;
      for (const r of sorted) acc += r[key] * r.totalLast24h;
      return Math.round(acc / total24);
    };
    const slowest = [...sorted].sort((a, b) => b.p95 - a.p95).slice(0, 10);
    return {
      source,
      generatedAt: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.bootAt) / 1000),
      totalRequestsHour: totalHour,
      totalRequests24h: total24,
      errorRateHour: totalHour ? errHour / totalHour : 0,
      errorRate24h: total24 ? err24 / total24 : 0,
      rps: totalHour / 3600,
      p50Global: weightedP('p50'),
      p95Global: weightedP('p95'),
      p99Global: weightedP('p99'),
      routes: sorted.slice(0, 100),
      slowestRoutes: slowest,
    };
  }
}

// ─── pure helpers ──────────────────────────────────────────────────────

function percentile(sortedAsc: number[], p: number): number {
  if (!sortedAsc.length) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * p));
  return Math.round(sortedAsc[idx]);
}

/**
 * Estimate p50/p95/p99 from a Prometheus histogram bucket map.
 * Buckets are cumulative (le=10 => count of obs ≤ 10ms etc.).
 */
function estimatePercentilesFromBuckets(
  bucket: Record<string, number>,
  count: number,
): { p50: number; p95: number; p99: number } {
  if (count === 0 || Object.keys(bucket).length === 0) {
    return { p50: 0, p95: 0, p99: 0 };
  }
  const sorted = Object.entries(bucket)
    .map(([le, c]) => ({ le: le === '+Inf' ? Number.POSITIVE_INFINITY : Number(le), c }))
    .filter((b) => !Number.isNaN(b.le))
    .sort((a, b) => a.le - b.le);
  const findP = (p: number) => {
    const target = count * p;
    for (const b of sorted) {
      if (b.c >= target) return Number.isFinite(b.le) ? Math.round(b.le) : 10_000;
    }
    return 0;
  };
  return { p50: findP(0.5), p95: findP(0.95), p99: findP(0.99) };
}
