import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { WebhookService } from './webhook.service';

@Injectable()
export class WebhookCron {
  private readonly logger = new Logger(WebhookCron.name);

  constructor(private readonly hooks: WebhookService) {}

  /** 每 5 分钟扫一次最近 10 分钟内的 webhook 死信集中告警 */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async sweepDead() {
    try {
      const r = await this.hooks.sweepDeadAlerts(10);
      if (r.deadInWindow > 0) {
        this.logger.log(`sweepDeadAlerts: deadInWindow=${r.deadInWindow} alerted=${r.alerted}`);
      }
    } catch (e: any) {
      this.logger.error(`sweepDeadAlerts failed: ${e.message}`);
    }
  }
}
