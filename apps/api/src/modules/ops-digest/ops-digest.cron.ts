import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OpsDigestService } from './ops-digest.service';

@Injectable()
export class OpsDigestCron {
  private readonly logger = new Logger(OpsDigestCron.name);

  constructor(private readonly digest: OpsDigestService) {}

  /**
   * 每周一早上 9 点（UTC）发送 weekly digest。
   * 选周一 9am UTC = 北京下午 5 点 / 旧金山凌晨 1 点 —— ops 早上看到的第一封邮件。
   */
  @Cron('0 9 * * 1', { name: 'weekly_ops_digest', timeZone: 'UTC' })
  async weekly() {
    try {
      const r = await this.digest.sendWeekly();
      this.logger.log(`weekly digest: ${JSON.stringify(r)}`);
    } catch (e: any) {
      this.logger.error(`weekly digest failed: ${e.message}`);
    }
  }
}
