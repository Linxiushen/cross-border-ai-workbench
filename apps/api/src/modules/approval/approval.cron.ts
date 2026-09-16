import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ApprovalService } from './approval.service';

/**
 * ApprovalExpiryCron —— hourly sweep to auto-deny stale pending requests.
 *
 * 跟 RetentionService 风格保持一致（@nestjs/schedule + UTC）。把 cron 单独
 * 拎出来而不是塞进 ApprovalService，是为了让单测时可以独立 stub 时间逻辑。
 */
@Injectable()
export class ApprovalExpiryCron {
  private readonly logger = new Logger(ApprovalExpiryCron.name);

  constructor(private readonly approvals: ApprovalService) {}

  /** 每小时整点（UTC）扫描一次。 */
  @Cron('0 * * * *', { name: 'approval_expiry_sweep', timeZone: 'UTC' })
  async sweep(): Promise<{ expired: number }> {
    try {
      const result = await this.approvals.sweepExpired();
      if (result.expired > 0) {
        this.logger.log(`expired ${result.expired} approval request(s)`);
      }
      return result;
    } catch (e: any) {
      this.logger.warn(`approval expiry sweep failed: ${e?.message ?? e}`);
      return { expired: 0 };
    }
  }
}
