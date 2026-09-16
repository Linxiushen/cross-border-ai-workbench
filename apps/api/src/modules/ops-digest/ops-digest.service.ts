import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { AlertService } from '../alert/alert.service';
import { ModelRouterService } from '../router/model-router.service';

/**
 * Weekly Ops Digest — 把上周的 LLM 成本 / 告警噪音 / webhook 健康打包成一封邮件，
 * 周一早上发给 ops 邮箱（走 AlertService → email sink，复用现有 dedupe / 渲染管道）。
 *
 * 设计:
 *   - 一次 SQL 取全部数据，组装成结构化 payload
 *   - 渲染成 markdown-like body + 关键指标进 fields → AlertService 的 HTML email 自动有色块表格
 *   - severity = info（不应该自动 dedupe，每周都该到）+ force = true（彻底绕过 dedupe，万一上周也发过同名）
 *
 * 不在这里做的事:
 *   - 不再次实现 email sender —— 完全靠 AlertService.send() 的 Resend / log sink
 *   - 不查全部历史 —— 只关心上周 7 天，扫描可控
 */
@Injectable()
export class OpsDigestService {
  private readonly logger = new Logger(OpsDigestService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly alerts?: AlertService,
    @Optional() private readonly router?: ModelRouterService,
  ) {}

  /** 组装上周（过去 7×24h）的运营数据 */
  async composeWeekly(): Promise<{
    period: { start: Date; end: Date };
    cost: {
      actualUsd: number;
      baselineOpusUsd: number;
      savedUsd: number;
      savedPct: number;
      tierMix: Record<string, number>;
      totalCalls: number;
    };
    topTenants: Array<{ tenantId: string; actualUsd: number; calls: number }>;
    topModels: Array<{ model: string; actualUsd: number; calls: number }>;
    alerts: {
      total: number;
      bySeverity: Record<string, number>;
      delivered: number;
      deduped: number;
      noisy: Array<{ dedupeKey: string; severity: string; count: number }>;
    };
    webhooks: {
      deadJobs: number;
      dispatched: number;
      successRate: number;
    };
  }> {
    const end = new Date();
    const start = new Date(end.getTime() - 7 * 86400_000);

    // ── Cost
    const savings = (await this.router?.savingsReport(7)) ?? null;
    const cost = savings?.totals
      ? {
          actualUsd: savings.totals.actualUsd,
          baselineOpusUsd: savings.totals.baselineUsd,
          savedUsd: savings.totals.savedUsd,
          savedPct: savings.totals.savedPct,
          tierMix: savings.totals.tierMix as Record<string, number>,
          totalCalls: savings.totals.calls,
        }
      : { actualUsd: 0, baselineOpusUsd: 0, savedUsd: 0, savedPct: 0, tierMix: {}, totalCalls: 0 };

    // ── Top tenants
    const tenantRows: any[] = await (this.prisma.modelUsage.groupBy as any)({
      by: ['tenantId'],
      where: { createdAt: { gte: start }, tenantId: { not: null } },
      _sum: { actualUsdMicro: true },
      _count: { _all: true },
      orderBy: { _sum: { actualUsdMicro: 'desc' } },
      take: 3,
    });
    const topTenants = tenantRows.map((r: any) => ({
      tenantId: r.tenantId ?? 'unknown',
      actualUsd: +(Number(r._sum.actualUsdMicro ?? 0n) / 1_000_000).toFixed(4),
      calls: r._count._all,
    }));

    // ── Top models
    const modelRows: any[] = await (this.prisma.modelUsage.groupBy as any)({
      by: ['model'],
      where: { createdAt: { gte: start } },
      _sum: { actualUsdMicro: true },
      _count: { _all: true },
      orderBy: { _sum: { actualUsdMicro: 'desc' } },
      take: 3,
    });
    const topModels = modelRows.map((r: any) => ({
      model: r.model,
      actualUsd: +(Number(r._sum.actualUsdMicro ?? 0n) / 1_000_000).toFixed(4),
      calls: r._count._all,
    }));

    // ── Alerts
    const alertRows = await this.prisma.alertLog.findMany({
      where: { createdAt: { gte: start } },
      select: { severity: true, deduped: true, sent: true, dedupeKey: true },
    });
    const bySeverity: Record<string, number> = {};
    let delivered = 0;
    let deduped = 0;
    const byKey = new Map<string, { dedupeKey: string; severity: string; count: number }>();
    for (const a of alertRows) {
      bySeverity[a.severity] = (bySeverity[a.severity] ?? 0) + 1;
      if (a.deduped) deduped++;
      if (a.sent) delivered++;
      const k = `${a.severity}:${a.dedupeKey}`;
      const e = byKey.get(k) ?? { dedupeKey: a.dedupeKey, severity: a.severity, count: 0 };
      e.count++;
      byKey.set(k, e);
    }
    const noisy = Array.from(byKey.values()).sort((a, b) => b.count - a.count).slice(0, 5);

    // ── Webhook health
    const dispatched = await this.prisma.webhookDelivery.count({
      where: { attemptedAt: { gte: start } },
    });
    const succeeded = await this.prisma.webhookDelivery.count({
      where: { attemptedAt: { gte: start }, status: 'succeeded' },
    });
    const deadJobs = await this.prisma.jobQueueItem.count({
      where: { queue: 'webhook-delivery', status: 'dead', finishedAt: { gte: start } },
    });

    return {
      period: { start, end },
      cost,
      topTenants,
      topModels,
      alerts: { total: alertRows.length, bySeverity, delivered, deduped, noisy },
      webhooks: {
        deadJobs,
        dispatched,
        successRate: dispatched > 0 ? +(succeeded / dispatched).toFixed(3) : 1,
      },
    };
  }

  /** 渲染成文本 body，AlertService 的 HTML 渲染会把它包成有色 header */
  renderBody(d: Awaited<ReturnType<OpsDigestService['composeWeekly']>>): string {
    const lines: string[] = [];
    lines.push(`Week of ${d.period.start.toISOString().slice(0, 10)} → ${d.period.end.toISOString().slice(0, 10)}`);
    lines.push('');
    lines.push('LLM COST');
    lines.push(`  Actual: $${d.cost.actualUsd.toFixed(2)} (${d.cost.totalCalls} calls)`);
    lines.push(`  All-Opus baseline: $${d.cost.baselineOpusUsd.toFixed(2)}`);
    lines.push(`  Saved: $${d.cost.savedUsd.toFixed(2)} (${d.cost.savedPct.toFixed(1)}%)`);
    if (Object.keys(d.cost.tierMix).length) {
      const mix = Object.entries(d.cost.tierMix).map(([k, v]) => `${k}=${v}%`).join(', ');
      lines.push(`  Tier mix: ${mix}`);
    }
    lines.push('');

    if (d.topTenants.length) {
      lines.push('TOP TENANTS');
      for (const t of d.topTenants) {
        lines.push(`  ${t.tenantId.slice(0, 8)}…  $${t.actualUsd.toFixed(4)}  (${t.calls} calls)`);
      }
      lines.push('');
    }

    if (d.topModels.length) {
      lines.push('TOP MODELS');
      for (const m of d.topModels) {
        lines.push(`  ${m.model}  $${m.actualUsd.toFixed(4)}  (${m.calls} calls)`);
      }
      lines.push('');
    }

    lines.push('ALERTS');
    lines.push(`  Total: ${d.alerts.total} (delivered ${d.alerts.delivered}, deduped ${d.alerts.deduped})`);
    if (Object.keys(d.alerts.bySeverity).length) {
      const sev = Object.entries(d.alerts.bySeverity).map(([k, v]) => `${k}=${v}`).join(', ');
      lines.push(`  By severity: ${sev}`);
    }
    if (d.alerts.noisy.length) {
      lines.push('  Top noisy:');
      for (const n of d.alerts.noisy) {
        lines.push(`    [${n.severity}] ${n.dedupeKey} ×${n.count}`);
      }
    }
    lines.push('');

    lines.push('WEBHOOKS');
    lines.push(`  Deliveries dispatched: ${d.webhooks.dispatched}`);
    lines.push(`  Success rate: ${(d.webhooks.successRate * 100).toFixed(1)}%`);
    lines.push(`  Dead-letter jobs: ${d.webhooks.deadJobs}`);

    return lines.join('\n');
  }

  /** 真正发送：组装 + 渲染 + 走 AlertService → email */
  async sendWeekly(opts: { toEmail?: string; dedupeSuffix?: string; privateOnly?: boolean } = {}): Promise<{ sent: boolean; reason?: string }> {
    if (!this.alerts) return { sent: false, reason: 'alerts_unavailable' };
    const digest = await this.composeWeekly();
    const body = this.renderBody(digest);
    const monday = digest.period.end.toISOString().slice(0, 10);

    // 关键指标进 fields → 邮件 HTML 表格里会单独列
    const fields: Record<string, string | number> = {
      actualUsd: `$${digest.cost.actualUsd.toFixed(2)}`,
      savedUsd: `$${digest.cost.savedUsd.toFixed(2)} (${digest.cost.savedPct.toFixed(1)}%)`,
      totalCalls: digest.cost.totalCalls,
      alerts: digest.alerts.total,
      webhookSuccessRate: `${(digest.webhooks.successRate * 100).toFixed(1)}%`,
      webhookDeadJobs: digest.webhooks.deadJobs,
    };

    // dedupeKey: 周期性 cron 用 `ops.digest.weekly:<monday>`；admin 自助发到自己邮箱用独立 key 避免污染那条
    const dedupeKey = opts.dedupeSuffix
      ? `ops.digest.weekly:${monday}:${opts.dedupeSuffix}`
      : `ops.digest.weekly:${monday}`;

    return this.alerts.send({
      dedupeKey,
      severity: 'info',
      title: `Neptune Weekly Ops Digest · ${monday}`,
      body,
      fields,
      force: true, // 即使 dedupe 也强发（适合 ops 想手动重发查上周数据）
      toEmail: opts.toEmail,
      privateOnly: opts.privateOnly,
    });
  }
}
