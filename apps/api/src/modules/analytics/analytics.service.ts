import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * AnalyticsService — 当前实现：从 PG 聚合（够用到 10K events）。
 * 生产规模（>1M events/day）切到 ClickHouse：把 query() 实现替换为 CH client，
 * 写一条 ETL 把 PG audit_log + image_jobs + payment_orders 推到 CH。
 *
 * CH schema（参考 PRD §6.7）：
 *   ch.sales_events  (event_time, tenant_id, marketplace, asin, sku, units, revenue)
 *   ch.ad_events     (event_time, tenant_id, campaign_id, impressions, clicks, spend)
 *   ch.agent_events  (event_time, tenant_id, kind, duration_ms, credits)
 *
 * 这里给出 PG fallback，能跑通仪表盘 demo。
 */
@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Agent 调用次数 by day (最近 N 天) */
  async agentCallsTrend(tenantId: string, days = 14) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ day: Date; count: bigint; credits: bigint }>>`
      SELECT
        DATE_TRUNC('day', queued_at) AS day,
        COUNT(*) AS count,
        COALESCE(SUM(
          (SELECT amount FROM credit_holds h WHERE h.id = i.credit_hold_id)
        ), 0)::bigint AS credits
      FROM image_jobs i
      WHERE i.tenant_id = ${tenantId}::uuid AND queued_at >= ${since}
      GROUP BY day
      ORDER BY day ASC
    `;
    return rows.map((r) => ({
      day: r.day.toISOString().slice(0, 10),
      jobs: Number(r.count),
      credits: Number(r.credits),
    }));
  }

  /** Feature 用量占比 */
  async featureBreakdown(tenantId: string, days = 30) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.imageJob.groupBy({
      by: ['featureCode'],
      where: { tenantId, queuedAt: { gte: since } },
      _count: true,
    });
    return rows.map((r) => ({ feature: r.featureCode, count: r._count })).sort((a, b) => b.count - a.count);
  }

  /** 任务状态分布 */
  async jobStatus(tenantId: string, days = 7) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.imageJob.groupBy({
      by: ['status'],
      where: { tenantId, queuedAt: { gte: since } },
      _count: true,
    });
    return rows.map((r) => ({ status: r.status, count: r._count }));
  }

  /** 平均工具耗时（按 feature） */
  async featureLatency(tenantId: string, days = 14) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ feature: string; avg_ms: number; p95_ms: number; n: bigint }>>`
      SELECT
        feature_code AS feature,
        AVG(EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)::int AS avg_ms,
        PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)::int AS p95_ms,
        COUNT(*) AS n
      FROM image_jobs
      WHERE tenant_id = ${tenantId}::uuid AND status = 'done' AND queued_at >= ${since}
      GROUP BY feature_code
      ORDER BY n DESC
    `;
    return rows.map((r) => ({ ...r, n: Number(r.n) }));
  }

  /** 收入趋势（已支付订单） */
  async revenueTrend(tenantId: string, days = 30) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.$queryRaw<Array<{ day: Date; revenue_cents: bigint; orders: bigint }>>`
      SELECT
        DATE_TRUNC('day', paid_at) AS day,
        SUM(amount_cents)::bigint AS revenue_cents,
        COUNT(*) AS orders
      FROM payment_orders
      WHERE tenant_id = ${tenantId}::uuid AND status = 'paid' AND paid_at >= ${since}
      GROUP BY day
      ORDER BY day ASC
    `;
    return rows.map((r) => ({
      day: r.day.toISOString().slice(0, 10),
      revenue: Number(r.revenue_cents) / 100,
      orders: Number(r.orders),
    }));
  }

  /** 关键 KPI 汇总 */
  async kpiSummary(tenantId: string) {
    const [jobs7d, jobs30d, paidOrders, ledgerLast] = await Promise.all([
      this.prisma.imageJob.count({
        where: { tenantId, queuedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
      }),
      this.prisma.imageJob.count({
        where: { tenantId, queuedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
      }),
      this.prisma.paymentOrder.aggregate({
        where: { tenantId, status: 'paid' },
        _sum: { amountCents: true },
        _count: true,
      }),
      this.prisma.creditLedgerEntry.findFirst({
        where: { tenantId },
        orderBy: { id: 'desc' },
        select: { balanceAfter: true },
      }),
    ]);
    return {
      balance: ledgerLast?.balanceAfter ?? 0,
      jobs7d,
      jobs30d,
      lifetimeRevenue: (paidOrders._sum.amountCents ?? 0) / 100,
      lifetimeOrders: paidOrders._count,
    };
  }
}
