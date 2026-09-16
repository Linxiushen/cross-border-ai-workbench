import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ModelRouterService } from './model-router.service';

@Injectable()
export class RouterCron {
  private readonly logger = new Logger(RouterCron.name);

  constructor(private readonly router: ModelRouterService) {}

  /**
   * 每小时刷新 model_usage_daily：覆盖今天 + 昨天。
   * 选小时频率是为了"今天的成本看板"不至于落后太多；昨天再刷一遍是为了拿到完整日总（DST/timezone 漂移兜底）。
   */
  @Cron(CronExpression.EVERY_HOUR, { name: 'model_usage_rollup' })
  async hourly() {
    try {
      const r = await this.router.rollupDaily({ backfillDays: 2 });
      this.logger.log(`rollupDaily: rolled=${r.rolled}`);
    } catch (e: any) {
      this.logger.error(`rollupDaily failed: ${e.message}`);
    }
  }

  /** 手动触发（admin 排查 / 补数） */
  async runNow(backfillDays = 7) {
    return this.router.rollupDaily({ backfillDays });
  }
}
