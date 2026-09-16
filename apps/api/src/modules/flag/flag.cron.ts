import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FeatureFlagService } from './feature-flag.service';

@Injectable()
export class FlagCron {
  private readonly logger = new Logger(FlagCron.name);

  constructor(private readonly flags: FeatureFlagService) {}

  /**
   * 每天凌晨 2 点（UTC）算一次实验结果。
   * 提前到 2:00 是因为 attribution event 可能在午夜前后才完成 (timezone 缓冲)，
   * 拉到 2am 跑能拿到完整的 D-1 数据。
   */
  @Cron('0 2 * * *', { name: 'experiment_results_daily', timeZone: 'UTC' })
  async runDaily() {
    const started = Date.now();
    try {
      const r14 = await this.flags.computeAllExperimentResults({ windowDays: 14 });
      this.logger.log(`14d window: ${JSON.stringify(r14)} (${Date.now() - started}ms)`);
    } catch (e: any) {
      this.logger.error(`computeAllExperimentResults 14d failed: ${e.message}`);
    }
  }

  /** 手动 / 启动时可触发 */
  async runNow(windowDays = 14) {
    return this.flags.computeAllExperimentResults({ windowDays });
  }
}
