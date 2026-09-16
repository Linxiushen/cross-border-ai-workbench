import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';
import {
  bucketStart,
  mean,
  p50,
  p95,
  p99,
  percentile,
  pickBucketSec,
  round,
  slaBurn,
  type SlaBurn,
} from './sla.util';

/**
 * WorkflowAnalyticsService
 *
 * Per-workflow rollups that power the analytics dashboard:
 *
 *   - kpiStrip(): total runs / success rate / p50 + p95 latency / failed count / SLA burn
 *   - successRateSeries(): % success per time bucket (hourly / 6h / daily)
 *   - latencyPercentiles(): p50/p95/p99 series + per-node distribution
 *   - failureHeatmap(): node × time-bucket failure intensity
 *   - topFailingNodes(): which nodes fail most, ranked by count + by rate
 *   - costTrend(): rolls credit_ledger entries for ref_type='workflow_run' into a daily trend
 *   - retryHeatmap(): per-node retry attempts over the window
 *
 * Every query is tenant-scoped (404 if workflow doesn't belong to the tenant).
 * We intentionally read straight from workflow_runs / workflow_step_runs — at the
 * scale we ship for this demo (≤100K runs/tenant) PG is more than fast enough.
 * The SQL is parameterised to keep indexes hot.
 */
@Injectable()
export class WorkflowAnalyticsService {
  private readonly logger = new Logger(WorkflowAnalyticsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─── access guard ──────────────────────────────────────────

  /** Tenant-scoped lookup; returns workflow or 404. */
  private async guardWorkflow(tenantId: string, workflowId: string) {
    const wf = await this.prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { id: true, tenantId: true, name: true, status: true },
    });
    if (!wf || wf.tenantId !== tenantId) throw new NotFoundException('workflow not found');
    return wf;
  }

  // ─── KPI strip ─────────────────────────────────────────────

  async kpiStrip(tenantId: string, workflowId: string, days = 7, targetSuccessRate = 0.99) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);

    const runs = await this.prisma.workflowRun.findMany({
      where: { workflowId, tenantId, createdAt: { gte: since } },
      select: { id: true, status: true, durationMs: true, createdAt: true, finishedAt: true },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });

    const total = runs.length;
    const succeeded = runs.filter((r) => r.status === 'succeeded').length;
    const failed = runs.filter((r) => r.status === 'failed' || r.status === 'timeout' || r.status === 'canceled').length;
    const running = runs.filter((r) => r.status === 'running' || r.status === 'queued').length;
    const successRate = total > 0 ? succeeded / total : 0;
    const durations = runs
      .filter((r) => typeof r.durationMs === 'number' && r.durationMs! >= 0)
      .map((r) => r.durationMs as number);
    const burn: SlaBurn = slaBurn(total, failed, targetSuccessRate);

    return {
      windowDays: days,
      totalRuns: total,
      succeeded,
      failed,
      running,
      successRate: round(successRate, 4),
      p50Ms: Math.round(p50(durations)),
      p95Ms: Math.round(p95(durations)),
      p99Ms: Math.round(p99(durations)),
      avgMs: Math.round(mean(durations)),
      slaBurn: burn,
      lastRunAt: runs[0]?.createdAt ?? null,
    };
  }

  // ─── Success-rate series ──────────────────────────────────

  async successRateSeries(tenantId: string, workflowId: string, days = 14) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);
    const sizeSec = pickBucketSec(days);

    const runs = await this.prisma.workflowRun.findMany({
      where: { workflowId, tenantId, createdAt: { gte: since } },
      select: { status: true, createdAt: true },
      take: 20_000,
    });

    const buckets = new Map<string, { total: number; succeeded: number; failed: number }>();
    for (const r of runs) {
      const key = bucketStart(r.createdAt, sizeSec).toISOString();
      const slot = buckets.get(key) ?? { total: 0, succeeded: 0, failed: 0 };
      slot.total += 1;
      if (r.status === 'succeeded') slot.succeeded += 1;
      if (r.status === 'failed' || r.status === 'timeout' || r.status === 'canceled') slot.failed += 1;
      buckets.set(key, slot);
    }
    const series = [...buckets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([bucket, v]) => ({
        bucket,
        total: v.total,
        succeeded: v.succeeded,
        failed: v.failed,
        successRate: v.total > 0 ? round(v.succeeded / v.total, 4) : 0,
      }));
    return { sizeSec, points: series };
  }

  // ─── Latency percentiles ─────────────────────────────────

  async latencyPercentiles(tenantId: string, workflowId: string, days = 14) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);
    const sizeSec = pickBucketSec(days);

    const runs = await this.prisma.workflowRun.findMany({
      where: {
        workflowId,
        tenantId,
        createdAt: { gte: since },
        status: 'succeeded',
        durationMs: { not: null },
      },
      select: { durationMs: true, createdAt: true },
      take: 20_000,
    });

    const buckets = new Map<string, number[]>();
    for (const r of runs) {
      if (r.durationMs == null) continue;
      const key = bucketStart(r.createdAt, sizeSec).toISOString();
      const arr = buckets.get(key) ?? [];
      arr.push(r.durationMs);
      buckets.set(key, arr);
    }
    const points = [...buckets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([bucket, arr]) => ({
        bucket,
        n: arr.length,
        p50: Math.round(p50(arr)),
        p95: Math.round(p95(arr)),
        p99: Math.round(p99(arr)),
        avg: Math.round(mean(arr)),
      }));
    return { sizeSec, points };
  }

  // ─── Top failing nodes ────────────────────────────────────

  async topFailingNodes(tenantId: string, workflowId: string, days = 14, limit = 10) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);

    const rows = await this.prisma.$queryRaw<Array<{
      node_id: string;
      node_type: string;
      total: bigint;
      failed: bigint;
      avg_ms: number | null;
    }>>`
      SELECT
        s.node_id,
        s.node_type,
        COUNT(*)::bigint AS total,
        COUNT(*) FILTER (WHERE s.status::text = 'failed')::bigint AS failed,
        AVG(s.duration_ms)::int AS avg_ms
      FROM workflow_step_runs s
      JOIN workflow_runs r ON r.id = s.run_id
      WHERE r.workflow_id = ${workflowId}::uuid
        AND r.tenant_id = ${tenantId}::uuid
        AND r.created_at >= ${since}
      GROUP BY s.node_id, s.node_type
      HAVING COUNT(*) FILTER (WHERE s.status::text = 'failed') > 0
      ORDER BY failed DESC, total DESC
      LIMIT ${Math.min(Math.max(limit, 1), 100)}
    `;
    return rows.map((r) => {
      const total = Number(r.total);
      const failed = Number(r.failed);
      return {
        nodeId: r.node_id,
        nodeType: r.node_type,
        total,
        failed,
        failureRate: total > 0 ? round(failed / total, 4) : 0,
        avgMs: r.avg_ms ?? 0,
      };
    });
  }

  // ─── Failure heatmap (node × bucket) ─────────────────────

  async failureHeatmap(tenantId: string, workflowId: string, days = 7) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);
    const sizeSec = pickBucketSec(days);

    const steps = await this.prisma.workflowStepRun.findMany({
      where: {
        run: { workflowId, tenantId, createdAt: { gte: since } },
        status: 'failed',
      },
      select: { nodeId: true, startedAt: true },
      take: 10_000,
    });

    // bucket × node → count
    const bucketSet = new Set<string>();
    const nodeSet = new Set<string>();
    const grid = new Map<string, Map<string, number>>(); // node → bucket → count

    for (const s of steps) {
      const ts = s.startedAt ?? new Date();
      const bucket = bucketStart(ts, sizeSec).toISOString();
      bucketSet.add(bucket);
      nodeSet.add(s.nodeId);
      const inner = grid.get(s.nodeId) ?? new Map<string, number>();
      inner.set(bucket, (inner.get(bucket) ?? 0) + 1);
      grid.set(s.nodeId, inner);
    }
    const buckets = [...bucketSet].sort();
    const nodes = [...nodeSet].sort();
    const cells: Array<{ nodeId: string; bucket: string; count: number }> = [];
    for (const n of nodes) {
      const inner = grid.get(n);
      if (!inner) continue;
      for (const b of buckets) {
        const v = inner.get(b) ?? 0;
        if (v > 0) cells.push({ nodeId: n, bucket: b, count: v });
      }
    }
    return { sizeSec, buckets, nodes, cells };
  }

  // ─── Retry heatmap (attempts > 1 over time) ──────────────

  async retryHeatmap(tenantId: string, workflowId: string, days = 7) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);

    const rows = await this.prisma.$queryRaw<Array<{
      node_id: string;
      attempts: number;
      n: bigint;
    }>>`
      SELECT
        s.node_id,
        MAX(s.attempt) AS attempts,
        COUNT(*)::bigint AS n
      FROM workflow_step_runs s
      JOIN workflow_runs r ON r.id = s.run_id
      WHERE r.workflow_id = ${workflowId}::uuid
        AND r.tenant_id = ${tenantId}::uuid
        AND r.created_at >= ${since}
        AND s.attempt > 1
      GROUP BY s.node_id
      ORDER BY attempts DESC, n DESC
      LIMIT 50
    `;
    return rows.map((r) => ({
      nodeId: r.node_id,
      maxAttempts: Number(r.attempts),
      retriedSteps: Number(r.n),
    }));
  }

  // ─── Cost trend (credit_ledger spend attributed to this workflow) ─

  async costTrend(tenantId: string, workflowId: string, days = 30) {
    await this.guardWorkflow(tenantId, workflowId);
    const since = new Date(Date.now() - days * 86_400_000);

    // CreditLedgerEntry.delta is negative for spend; we sum absolute spend
    // attributed to runs of this workflow. ref_type='workflow_run' for the
    // current engine; tolerate older formats too.
    const rows = await this.prisma.$queryRaw<Array<{ day: Date; spend: bigint; entries: bigint }>>`
      SELECT
        DATE_TRUNC('day', c.created_at) AS day,
        COALESCE(SUM(CASE WHEN c.delta < 0 THEN -c.delta ELSE 0 END), 0)::bigint AS spend,
        COUNT(*)::bigint AS entries
      FROM credit_ledger c
      WHERE c.tenant_id = ${tenantId}::uuid
        AND c.created_at >= ${since}
        AND (
          c.ref_type = 'workflow_run'
          OR c.ref_type = 'workflow'
        )
        AND c.ref_id IN (
          SELECT r.id FROM workflow_runs r WHERE r.workflow_id = ${workflowId}::uuid
        )
      GROUP BY day
      ORDER BY day ASC
    `;

    // Also derive a duration-based proxy for cost trend so the chart still
    // shows movement when credit_ledger isn't wired (demo data path).
    const durationRows = await this.prisma.$queryRaw<Array<{ day: Date; total_ms: bigint; runs: bigint }>>`
      SELECT
        DATE_TRUNC('day', r.created_at) AS day,
        COALESCE(SUM(r.duration_ms), 0)::bigint AS total_ms,
        COUNT(*)::bigint AS runs
      FROM workflow_runs r
      WHERE r.workflow_id = ${workflowId}::uuid
        AND r.tenant_id = ${tenantId}::uuid
        AND r.created_at >= ${since}
      GROUP BY day
      ORDER BY day ASC
    `;

    const spendByDay = new Map<string, { spend: number; entries: number }>();
    for (const r of rows) {
      const k = r.day.toISOString().slice(0, 10);
      spendByDay.set(k, { spend: Number(r.spend), entries: Number(r.entries) });
    }
    const durationByDay = new Map<string, { totalMs: number; runs: number }>();
    for (const r of durationRows) {
      const k = r.day.toISOString().slice(0, 10);
      durationByDay.set(k, { totalMs: Number(r.total_ms), runs: Number(r.runs) });
    }
    const days_ = new Set<string>([...spendByDay.keys(), ...durationByDay.keys()]);
    const series = [...days_].sort().map((day) => {
      const s = spendByDay.get(day);
      const d = durationByDay.get(day);
      return {
        day,
        credits: s?.spend ?? 0,
        entries: s?.entries ?? 0,
        runs: d?.runs ?? 0,
        // proxy "cost units" = runtime-seconds, when credit_ledger isn't populated.
        runtimeSec: d ? Math.round(d.totalMs / 1000) : 0,
      };
    });
    return { windowDays: days, series };
  }

  // ─── Composite (used by KPI strip page for one-shot fetch) ───

  async overview(tenantId: string, workflowId: string, days = 7) {
    const [kpi, success, latency, top, dlq] = await Promise.all([
      this.kpiStrip(tenantId, workflowId, days),
      this.successRateSeries(tenantId, workflowId, days),
      this.latencyPercentiles(tenantId, workflowId, days),
      this.topFailingNodes(tenantId, workflowId, days, 5),
      this.dlqSize(tenantId, workflowId),
    ]);
    return { kpi, success, latency, topFailingNodes: top, dlq };
  }

  // ─── DLQ size (used by KPI strip + dlq_growth alert) ─────

  async dlqSize(tenantId: string, workflowId: string) {
    // WorkflowDeadLetter was introduced by stream A. We treat its absence at
    // schema generate time as a soft failure (returns 0) so this module can
    // ship before stream A's migration is applied locally.
    try {
      const dl = (this.prisma as any).workflowDeadLetter;
      if (!dl) return { open: 0, resolved: 0 };
      const [openCount, resolvedCount] = await Promise.all([
        dl.count({ where: { tenantId, workflowId, status: 'open' } }),
        dl.count({ where: { tenantId, workflowId, status: 'resolved' } }),
      ]);
      return { open: openCount, resolved: resolvedCount };
    } catch (e: any) {
      this.logger.debug(`dlqSize fallback: ${e?.message ?? e}`);
      return { open: 0, resolved: 0 };
    }
  }

  /**
   * Tenant-wide quick stats (used by the workflows index page +
   * by the failure-rate alert rule when scope is "all workflows").
   */
  async tenantOverview(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.workflowRun.groupBy({
      by: ['workflowId', 'status'],
      where: { tenantId, createdAt: { gte: since } },
      _count: { _all: true },
    });
    const byWorkflow = new Map<string, { total: number; succeeded: number; failed: number }>();
    for (const r of rows) {
      const slot = byWorkflow.get(r.workflowId) ?? { total: 0, succeeded: 0, failed: 0 };
      slot.total += r._count._all;
      if (r.status === 'succeeded') slot.succeeded += r._count._all;
      if (r.status === 'failed' || r.status === 'timeout' || r.status === 'canceled') {
        slot.failed += r._count._all;
      }
      byWorkflow.set(r.workflowId, slot);
    }
    let total = 0, succeeded = 0, failed = 0;
    for (const v of byWorkflow.values()) {
      total += v.total;
      succeeded += v.succeeded;
      failed += v.failed;
    }
    return {
      windowDays: days,
      total,
      succeeded,
      failed,
      successRate: total > 0 ? round(succeeded / total, 4) : 0,
      byWorkflow: [...byWorkflow.entries()].map(([id, v]) => ({
        workflowId: id,
        total: v.total,
        succeeded: v.succeeded,
        failed: v.failed,
        successRate: v.total > 0 ? round(v.succeeded / v.total, 4) : 0,
      })).sort((a, b) => b.failed - a.failed),
    };
  }

  // ─── helpers exported for alert-evaluator reuse ─────────

  /**
   * Compute aggregated metrics for an alert rule's "scope" (workflow or whole tenant)
   * over the rule's window. Returns counts the evaluator can compare to its threshold
   * without re-running the heavier per-bucket queries.
   */
  async ruleAggregate(tenantId: string, workflowId: string | null, windowMin: number) {
    const since = new Date(Date.now() - windowMin * 60_000);
    const where: any = { tenantId, createdAt: { gte: since } };
    if (workflowId) where.workflowId = workflowId;
    const runs = await this.prisma.workflowRun.findMany({
      where,
      select: { status: true, durationMs: true },
      take: 50_000,
    });
    const total = runs.length;
    const failed = runs.filter(
      (r) => r.status === 'failed' || r.status === 'timeout' || r.status === 'canceled',
    ).length;
    const durations = runs
      .filter((r) => typeof r.durationMs === 'number')
      .map((r) => r.durationMs as number);
    return {
      total,
      failed,
      failureRate: total > 0 ? failed / total : 0,
      p50Ms: p50(durations),
      p95Ms: p95(durations),
      p99Ms: p99(durations),
      p99thAt: percentile(durations, 0.999),
    };
  }
}
