import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../../common/prisma.service';

const RAW_RETENTION_DAYS = 90;       // 原始 plan_step_traces 保留窗
const ROLLUP_BACKFILL_DAYS = 7;      // 每次跑 rollup 重新计算最近 N 天（兜底之前缺失/未完整的天）

/**
 * Plan step trace 生命周期管理:
 *   - 每日凌晨 5:00 UTC 跑 daily()
 *     1. ROLLUP: 把最近 7 天的原始 trace 用 percentile_cont 算出 P50/P95/P99 写到 plan_step_daily_p95
 *        (跑 7 天而不是 1 天: 兜底 + 让昨天数据完整入档)
 *     2. PURGE: 删除 > 90 天的原始 trace
 *   - 长期趋势查询走 plan_step_daily_p95（数据小，索引快）
 *   - 7 天内的"实时" P95 仍可查原始表（数据量小，PG percentile_cont 够快）
 *
 * 这是数据库生命周期的标准模式: hot raw + warm aggregate + cold drop。
 */
@Injectable()
export class PlanStepRollupService {
  private readonly logger = new Logger(PlanStepRollupService.name);

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  @Cron('0 5 * * *', { name: 'plan_step_rollup_daily', timeZone: 'UTC' })
  async daily() {
    try {
      const rolled = await this.rollup(ROLLUP_BACKFILL_DAYS);
      const purged = await this.purgeOld(RAW_RETENTION_DAYS);
      this.logger.log(`plan_step rollup: ${rolled} day-rows upserted; purged ${purged} raw traces older than ${RAW_RETENTION_DAYS}d`);
    } catch (e: any) {
      this.logger.error(`plan_step daily failed: ${e.message}`);
    }
  }

  /** Rollup 最近 N 天到 plan_step_daily_p95（PG percentile_cont 一条 SQL 搞定） */
  async rollup(days = ROLLUP_BACKFILL_DAYS): Promise<number> {
    if (!this.prisma) return 0;
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (days - 1));

    // INSERT ... ON CONFLICT UPDATE: 同 (day, tool_name) 重跑会覆盖（昨天再次跑能拿到完整数据）
    const r = await this.prisma.$executeRaw`
      INSERT INTO plan_step_daily_p95 (day, tool_name, count, p50_ms, p95_ms, p99_ms, max_ms, avg_ms, computed_at)
      SELECT
        date_trunc('day', created_at)::date AS day,
        tool_name,
        COUNT(*)::int AS count,
        percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms)::int AS p50_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS p95_ms,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms)::int AS p99_ms,
        MAX(duration_ms) AS max_ms,
        AVG(duration_ms)::int AS avg_ms,
        NOW() AS computed_at
      FROM plan_step_traces
      WHERE status = 'done' AND duration_ms > 0 AND created_at >= ${since}
      GROUP BY 1, 2
      ON CONFLICT (day, tool_name) DO UPDATE
        SET count = EXCLUDED.count,
            p50_ms = EXCLUDED.p50_ms,
            p95_ms = EXCLUDED.p95_ms,
            p99_ms = EXCLUDED.p99_ms,
            max_ms = EXCLUDED.max_ms,
            avg_ms = EXCLUDED.avg_ms,
            computed_at = NOW()
    `;
    return Number(r);
  }

  /** 删除 > N 天的原始 trace */
  async purgeOld(retentionDays = RAW_RETENTION_DAYS): Promise<number> {
    if (!this.prisma) return 0;
    const cutoff = new Date(Date.now() - retentionDays * 86400_000);
    const r = await this.prisma.planStepTrace.deleteMany({ where: { createdAt: { lt: cutoff } } });
    return r.count;
  }

  /**
   * 长期趋势查询: 最近 N 天的 daily P95 series（按 tool 分组），UI 画折线图。
   */
  async series(opts: { days?: number; toolName?: string } = {}): Promise<Array<{
    day: string;
    toolName: string;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    count: number;
  }>> {
    if (!this.prisma) return [];
    const days = Math.min(opts.days ?? 30, 180);
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (days - 1));
    const rows = await this.prisma.planStepDailyP95.findMany({
      where: { day: { gte: since }, ...(opts.toolName ? { toolName: opts.toolName } : {}) },
      orderBy: [{ day: 'asc' }, { toolName: 'asc' }],
    });
    return rows.map((r) => ({
      day: r.day.toISOString().slice(0, 10),
      toolName: r.toolName,
      p50Ms: r.p50Ms,
      p95Ms: r.p95Ms,
      p99Ms: r.p99Ms,
      count: r.count,
    }));
  }
}
