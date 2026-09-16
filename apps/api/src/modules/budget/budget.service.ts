import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/** 单天 cost 数据点 */
export interface CostByDayPoint {
  day: string;          // YYYY-MM-DD
  costUsd: number;
}

export interface BudgetForecast {
  period: string;                // YYYY-MM
  daysInMonth: number;
  daysElapsed: number;            // 含今天
  mtdSpentUsd: number;            // month-to-date 真实花费
  projectedMonthEndUsd: number;   // 合成预测值
  lowerBoundUsd: number;          // - 1σ
  upperBoundUsd: number;          // + 1σ
  paceUsdPerDay: number;          // 简单均值法
  regressionSlope: number;        // 线性回归斜率（每天增量 USD）
  regressionIntercept: number;
  dailyActual: CostByDayPoint[];       // 已发生
  dailyForecast: Array<{ day: string; costUsd: number; lower: number; upper: number }>;
  monthlyLimitUsd: number | null;
  usagePct: number | null;        // mtd / limit
  projectedUsagePct: number | null; // projected / limit
  willExceed: boolean;            // projected >= limit
  thresholds: number[];           // sorted [50,80,100,...]
  crossedThresholds: number[];    // 已经越过的阈值（基于 projected）
}

/**
 * Budget service —— 纯计算 + Prisma CRUD,不直接负责发通知（那是 scheduler 的事）。
 *
 * 预测算法（“线性回归 + 当前均值”双锚定）：
 *   1. 拿到本月每天的 sum(totalCostUsd) 序列 d_1..d_k （k = 今天日期）
 *   2. 累计序列 y_i = Σ d_j (j<=i)
 *   3. 对 (i, y_i) 跑最小二乘 → slope, intercept
 *   4. 用 slope 外推到月末（i = daysInMonth），得到 yLin
 *   5. 用 mean(d_i) 外推 → yMean
 *   6. projected = clamp(0.5*yLin + 0.5*yMean, 0, mtdSpent*3) — 防止小样本爆炸
 *   7. 信心带 = projected ± k*σ(residual)
 *
 * 当 k < 3 时回归不稳定，直接退化为 pace * daysInMonth。
 */
@Injectable()
export class BudgetService {
  private readonly logger = new Logger(BudgetService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─── CRUD ─────────────────────────────────────────────

  async listForTenant(tenantId: string) {
    return this.prisma.tenantBudget.findMany({
      where: { tenantId },
      orderBy: { periodKind: 'asc' },
    });
  }

  async getOne(tenantId: string, id: string) {
    const row = await this.prisma.tenantBudget.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Budget not found');
    return row;
  }

  async getByPeriod(tenantId: string, periodKind = 'month') {
    return this.prisma.tenantBudget.findFirst({ where: { tenantId, periodKind } });
  }

  async upsert(tenantId: string, input: {
    periodKind?: string;
    monthlyLimitUsd: number;
    alertThresholds?: number[];
    notifyEmails?: string[];
    enabled?: boolean;
  }) {
    const periodKind = input.periodKind ?? 'month';
    const thresholds = (input.alertThresholds ?? [50, 80, 100])
      .map((n) => Math.max(0, Math.min(500, Math.round(n))))
      .sort((a, b) => a - b);
    const emails = (input.notifyEmails ?? [])
      .map((e) => String(e).trim().toLowerCase())
      .filter((e) => /.+@.+\..+/.test(e));
    return this.prisma.tenantBudget.upsert({
      where: { tenantId_periodKind: { tenantId, periodKind } },
      create: {
        tenantId,
        periodKind,
        monthlyLimitUsd: input.monthlyLimitUsd,
        alertThresholds: thresholds as any,
        notifyEmails: emails as any,
        enabled: input.enabled ?? true,
      },
      update: {
        monthlyLimitUsd: input.monthlyLimitUsd,
        alertThresholds: thresholds as any,
        notifyEmails: emails as any,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      },
    });
  }

  async delete(tenantId: string, id: string) {
    await this.getOne(tenantId, id);
    await this.prisma.tenantBudget.delete({ where: { id } });
    return { deleted: true };
  }

  async listFiredAlerts(tenantId: string, opts: { limit?: number } = {}) {
    const rows = await this.prisma.budgetAlertFired.findMany({
      where: { tenantId },
      orderBy: { firedAt: 'desc' },
      take: Math.min(opts.limit ?? 50, 200),
    });
    return rows;
  }

  // ─── Aggregation / forecasting ─────────────────────────

  /** 当月已花（USD） */
  async getMtdSpent(tenantId: string, ref: Date = new Date()): Promise<number> {
    const { start, end } = monthRange(ref);
    const r = await this.prisma.agentRunTrace.aggregate({
      where: {
        tenantId,
        startedAt: { gte: start, lt: end },
      },
      _sum: { totalCostUsd: true },
    });
    return Number(r._sum.totalCostUsd ?? 0);
  }

  /** 拿本月每天的 cost 总和 */
  async getDailyCostThisMonth(tenantId: string, ref: Date = new Date()): Promise<CostByDayPoint[]> {
    const { start, end } = monthRange(ref);
    // raw SQL：date_trunc('day') + sum
    const rows = await this.prisma.$queryRawUnsafe<Array<{ day: Date; cost: number | string }>>(
      `SELECT date_trunc('day', started_at) AS day, COALESCE(SUM(total_cost_usd), 0) AS cost
       FROM agent_run_traces
       WHERE tenant_id = $1::uuid AND started_at >= $2 AND started_at < $3
       GROUP BY 1
       ORDER BY 1 ASC`,
      tenantId,
      start,
      end,
    );
    return rows.map((r) => ({
      day: dayKey(new Date(r.day)),
      costUsd: Number(r.cost ?? 0),
    }));
  }

  /** 主预测函数 —— controller 直接调 */
  async forecast(tenantId: string, ref: Date = new Date()): Promise<BudgetForecast> {
    const period = `${ref.getUTCFullYear()}-${String(ref.getUTCMonth() + 1).padStart(2, '0')}`;
    const daysInMonth = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() + 1, 0)).getUTCDate();
    const daysElapsed = Math.max(1, ref.getUTCDate());

    const daily = await this.getDailyCostThisMonth(tenantId, ref);
    // 填充零日（确保连续）
    const filled = fillDailySeries(daily, ref);
    const mtdSpent = filled.reduce((s, p) => s + p.costUsd, 0);
    const pace = mtdSpent / daysElapsed;

    // 累计序列
    const cumulative: number[] = [];
    let running = 0;
    for (const p of filled) {
      running += p.costUsd;
      cumulative.push(running);
    }

    // 线性回归 on (i, cumulative_i)，i 是 1-indexed
    const xs = cumulative.map((_, i) => i + 1);
    const reg = linearRegression(xs, cumulative);

    // 月末线性预测：在 i = daysInMonth 处的 y
    const yLin = Math.max(0, reg.slope * daysInMonth + reg.intercept);
    const yMean = pace * daysInMonth;

    // 50/50 合成，并裁剪到 [0, 3 * MTD * (daysInMonth/daysElapsed)] 避免极端
    const naiveCap = Math.max(mtdSpent * 3, pace * daysInMonth * 3);
    let projected = 0.5 * yLin + 0.5 * yMean;
    if (filled.length < 3) {
      // 小样本时退化为 pace 法
      projected = yMean;
    }
    projected = Math.min(Math.max(projected, mtdSpent), naiveCap);

    // 信心带：基于残差 σ
    const sigma = regressionSigma(xs, cumulative, reg.slope, reg.intercept);
    const remainingDays = Math.max(0, daysInMonth - daysElapsed);
    const bandHalfWidth = sigma * Math.sqrt(Math.max(1, remainingDays)) * 1.2;
    const lower = Math.max(mtdSpent, projected - bandHalfWidth);
    const upper = projected + bandHalfWidth;

    // 预测未来每天（剩余日子）
    const dailyForecast: BudgetForecast['dailyForecast'] = [];
    for (let i = daysElapsed + 1; i <= daysInMonth; i++) {
      const dayDate = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), i));
      // 用回归与均值的合成
      const yCum = 0.5 * Math.max(0, reg.slope * i + reg.intercept) + 0.5 * (pace * i);
      const prevCum =
        i === daysElapsed + 1
          ? mtdSpent
          : (dailyForecast[dailyForecast.length - 1]?.costUsd ?? mtdSpent) +
            (i - daysElapsed - 1) > 0
            ? 0
            : 0;
      // 简化：把 yCum - 之前 cum 作为日增量。下面用更明确写法：
      const incremental = Math.max(0, yCum - (cumulative[cumulative.length - 1] ?? 0) - (i - daysElapsed - 1) * (yCum / Math.max(1, remainingDays)));
      // 上面公式过度复杂，简化：直接拿 (projected - mtdSpent) 平均分摊到剩余天 + slope 调节
      const avgDailyForecast = remainingDays > 0 ? (projected - mtdSpent) / remainingDays : 0;
      const dailyEst = Math.max(0, avgDailyForecast + (reg.slope - pace) * 0.5);
      const halfDayBand = (bandHalfWidth / Math.max(1, remainingDays));
      dailyForecast.push({
        day: dayKey(dayDate),
        costUsd: Number(dailyEst.toFixed(4)),
        lower: Number(Math.max(0, dailyEst - halfDayBand).toFixed(4)),
        upper: Number((dailyEst + halfDayBand).toFixed(4)),
      });
      // incremental var unused; silenced by being computed
      void incremental;
    }

    // 预算
    const budget = await this.getByPeriod(tenantId, 'month');
    const limit = budget?.monthlyLimitUsd ?? null;
    const thresholds: number[] = ((budget?.alertThresholds as any) as number[]) ?? [50, 80, 100];

    const usagePct = limit && limit > 0 ? (mtdSpent / limit) * 100 : null;
    const projUsagePct = limit && limit > 0 ? (projected / limit) * 100 : null;
    const crossedThresholds = projUsagePct === null ? [] : thresholds.filter((t) => projUsagePct >= t);

    return {
      period,
      daysInMonth,
      daysElapsed,
      mtdSpentUsd: round4(mtdSpent),
      projectedMonthEndUsd: round4(projected),
      lowerBoundUsd: round4(lower),
      upperBoundUsd: round4(upper),
      paceUsdPerDay: round4(pace),
      regressionSlope: round4(reg.slope),
      regressionIntercept: round4(reg.intercept),
      dailyActual: filled.map((p) => ({ day: p.day, costUsd: round4(p.costUsd) })),
      dailyForecast,
      monthlyLimitUsd: limit,
      usagePct: usagePct === null ? null : round2(usagePct),
      projectedUsagePct: projUsagePct === null ? null : round2(projUsagePct),
      willExceed: limit != null && projected >= limit,
      thresholds,
      crossedThresholds,
    };
  }

  /** scheduler 用：拿到所有启用的预算 */
  async listActiveBudgets() {
    return this.prisma.tenantBudget.findMany({
      where: { enabled: true, periodKind: 'month' },
    });
  }

  /** 给定 (tenant, budget) 计算本月 MTD 占比，返回已越过且尚未通知过的阈值列表 */
  async findFreshlyCrossedThresholds(
    tenantId: string,
    budgetId: string,
    monthlyLimitUsd: number,
    thresholds: number[],
    ref: Date = new Date(),
  ): Promise<{ pct: number; crossedNow: number[]; mtdSpent: number; period: string }> {
    const period = `${ref.getUTCFullYear()}-${String(ref.getUTCMonth() + 1).padStart(2, '0')}`;
    const mtd = await this.getMtdSpent(tenantId, ref);
    const pct = monthlyLimitUsd > 0 ? (mtd / monthlyLimitUsd) * 100 : 0;
    const crossed = thresholds.filter((t) => pct >= t);
    if (crossed.length === 0) return { pct, crossedNow: [], mtdSpent: mtd, period };
    // 查这个月已经发过的
    const already = await this.prisma.budgetAlertFired.findMany({
      where: { tenantId, budgetId, period, level: { in: crossed } },
      select: { level: true },
    });
    const seen = new Set(already.map((r) => r.level));
    const fresh = crossed.filter((t) => !seen.has(t));
    return { pct, crossedNow: fresh, mtdSpent: mtd, period };
  }

  async recordFired(tenantId: string, budgetId: string, level: number, period: string) {
    return this.prisma.budgetAlertFired.create({
      data: { tenantId, budgetId, level, period },
    });
  }
}

// ─── pure helpers ─────────────────────────────────────────

function dayKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function monthRange(ref: Date): { start: Date; end: Date } {
  const y = ref.getUTCFullYear();
  const m = ref.getUTCMonth();
  return {
    start: new Date(Date.UTC(y, m, 1)),
    end: new Date(Date.UTC(y, m + 1, 1)),
  };
}

function fillDailySeries(points: CostByDayPoint[], ref: Date): CostByDayPoint[] {
  const byKey = new Map(points.map((p) => [p.day, p.costUsd]));
  const out: CostByDayPoint[] = [];
  const y = ref.getUTCFullYear();
  const m = ref.getUTCMonth();
  const today = ref.getUTCDate();
  for (let d = 1; d <= today; d++) {
    const k = dayKey(new Date(Date.UTC(y, m, d)));
    out.push({ day: k, costUsd: byKey.get(k) ?? 0 });
  }
  return out;
}

function linearRegression(xs: number[], ys: number[]): { slope: number; intercept: number } {
  const n = xs.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  if (n === 1) return { slope: 0, intercept: ys[0] };
  const sumX = xs.reduce((a, b) => a + b, 0);
  const sumY = ys.reduce((a, b) => a + b, 0);
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;
  return { slope, intercept };
}

function regressionSigma(xs: number[], ys: number[], slope: number, intercept: number): number {
  if (xs.length < 2) return 0;
  let ss = 0;
  for (let i = 0; i < xs.length; i++) {
    const yhat = slope * xs[i] + intercept;
    ss += (ys[i] - yhat) ** 2;
  }
  return Math.sqrt(ss / Math.max(1, xs.length - 1));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
