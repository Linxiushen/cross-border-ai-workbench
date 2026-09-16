import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AlertService } from './alert.service';
import { SloService } from '../metrics/slo.service';

@Injectable()
export class AlertCron {
  private readonly logger = new Logger(AlertCron.name);

  constructor(
    private readonly alerts: AlertService,
    @Optional() private readonly slo?: SloService,
  ) {}

  /** 每日凌晨 3 点（UTC）清理 30 天前的 alert_log，防止表无限膨胀 */
  @Cron('0 3 * * *', { name: 'alert_log_purge', timeZone: 'UTC' })
  async daily() {
    try {
      const r = await this.alerts.purgeOld(30);
      if (r.deleted > 0) this.logger.log(`alert_log purge: ${r.deleted} rows deleted`);
    } catch (e: any) {
      this.logger.error(`alert_log purge failed: ${e.message}`);
    }
  }

  /**
   * 每 5 分钟巡检一次：找出"突然大面积报错"的路由并告警。这正是今天那批
   * "加载失败 400"（query 参数没强转 → 多个列表接口全挂）静默活在生产、没人发现
   * 的盲区——有了这条巡检，类似的端点级故障会自动进 alert_log（配了 Slack/邮件还会推送）。
   *
   * 信号选择：**按路由**的小时错误率（不是全局）——全局错误率被正常的 401/令牌过期
   * 噪声污染、全局 p95 被 SSE 长连接（converse/notifications stream）拉爆，都不可用。
   * 过滤掉 auth/admin/health（鉴权门禁本就会 4xx，不算故障），只对"有真实流量且
   * 错误率畸高"的普通路由告警；每路由 24h 去重（AlertService 内置 dedupe）。
   */
  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'slo_route_error_watch' })
  async watchRouteErrors() {
    if (!this.slo) return;
    let overview;
    try {
      overview = await this.slo.overview();
    } catch (e: any) {
      this.logger.warn(`slo overview failed: ${e.message}`);
      return;
    }
    const EXCLUDE = /\/(admin|health|metrics)\b|\/auth\/(login|register|refresh)\b/;
    const broken = (overview.routes ?? [])
      .filter((r) => r.totalLastHour >= 20 && r.errorRateHour >= 0.5 && !EXCLUDE.test(r.route))
      .sort((a, b) => b.errorsLastHour - a.errorsLastHour)
      .slice(0, 8);
    for (const r of broken) {
      await this.alerts
        .send({
          dedupeKey: `slo.route-error:${r.method} ${r.route}`,
          severity: r.errorRateHour >= 0.9 ? 'critical' : 'warning',
          title: `端点报错率畸高: ${r.method} ${r.route}`,
          body:
            `过去 1 小时 ${r.route} 的错误率 ${(r.errorRateHour * 100).toFixed(0)}% ` +
            `(${r.errorsLastHour}/${r.totalLastHour})。该端点可能已损坏（如参数校验/契约变更），请尽快排查。`,
          fields: {
            route: `${r.method} ${r.route}`,
            errorRateHour: `${(r.errorRateHour * 100).toFixed(0)}%`,
            errorsLastHour: r.errorsLastHour,
            totalLastHour: r.totalLastHour,
            p95ms: Math.round(r.p95),
          },
        })
        .catch((e) => this.logger.warn(`alert send failed for ${r.route}: ${e?.message ?? e}`));
    }
    if (broken.length) this.logger.warn(`slo_route_error_watch: ${broken.length} route(s) over error threshold`);
  }
}
