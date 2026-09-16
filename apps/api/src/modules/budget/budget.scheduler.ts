import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BudgetService } from './budget.service';
import { NotificationService } from '../notification/notification.service';

/**
 * 每小时跑一次：扫描所有启用的 tenant budget，
 * 对每个比对当月 MTD/limit 与所有阈值，
 * 第一次越过的阈值 → 写 BudgetAlertFired + 发 in-app/email 通知。
 *
 * 注意：
 *   - 同一 (tenant, budget, level, period) 只发一次（DB 防重）
 *   - cost 数据来源是 AgentRunTrace.totalCostUsd, 与 forecast 对齐
 *   - 不抛错 —— 通知失败不能影响其它租户
 */
@Injectable()
export class BudgetScheduler {
  private readonly logger = new Logger(BudgetScheduler.name);

  constructor(
    private readonly budget: BudgetService,
    private readonly notifications: NotificationService,
  ) {}

  @Cron('0 * * * *', { name: 'budget_threshold_check', timeZone: 'UTC' })
  async hourlyCheck() {
    const started = Date.now();
    let scanned = 0;
    let fired = 0;
    try {
      const budgets = await this.budget.listActiveBudgets();
      for (const b of budgets) {
        scanned++;
        try {
          const limit = b.monthlyLimitUsd ?? 0;
          if (limit <= 0) continue;
          const thresholds = ((b.alertThresholds as any) as number[]) ?? [50, 80, 100];
          const result = await this.budget.findFreshlyCrossedThresholds(
            b.tenantId,
            b.id,
            limit,
            thresholds,
          );
          for (const level of result.crossedNow) {
            await this.budget.recordFired(b.tenantId, b.id, level, result.period);
            await this.notifyBreach({
              tenantId: b.tenantId,
              level,
              limit,
              pct: result.pct,
              spent: result.mtdSpent,
              period: result.period,
              emails: ((b.notifyEmails as any) as string[]) ?? [],
            });
            fired++;
          }
        } catch (e: any) {
          this.logger.warn(`budget check for tenant=${b.tenantId} failed: ${e.message}`);
        }
      }
      const ms = Date.now() - started;
      this.logger.log(`budget_threshold_check scanned=${scanned} fired=${fired} duration=${ms}ms`);
    } catch (e: any) {
      this.logger.error(`budget_threshold_check fatal: ${e.message}`);
    }
  }

  private async notifyBreach(input: {
    tenantId: string;
    level: number;
    limit: number;
    pct: number;
    spent: number;
    period: string;
    emails: string[];
  }) {
    const kind = input.level >= 100 ? 'error' : input.level >= 80 ? 'warning' : 'info';
    const title = `预算告警 · ${input.period} · 已使用 ${input.pct.toFixed(1)}% (阈值 ${input.level}%)`;
    const body = `本月（${input.period}）AI 成本 $${input.spent.toFixed(2)} 已越过 ${input.level}% 阈值（预算 $${input.limit.toFixed(2)}）。`;
    try {
      await this.notifications.push({
        tenantId: input.tenantId,
        kind: kind as any,
        title,
        body,
        actionUrl: '/settings/budget',
      });
    } catch (e: any) {
      this.logger.warn(`budget notification push failed: ${e.message}`);
    }
    // 邮件通知是 TODO：当前 NotificationService 不直接发邮件，
    // 但我们已经在 in-app 上发了一条 + notifyEmails 字段已落地，
    // 后续接 SES/Resend 时按 input.emails 发即可。日志先打出来方便审计。
    if (input.emails.length > 0) {
      this.logger.log(`(would-send-email) tenant=${input.tenantId} level=${input.level}% to=${input.emails.join(',')}`);
    }
  }
}
