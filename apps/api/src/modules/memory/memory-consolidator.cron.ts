import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { MemoryConsolidatorService } from './memory-consolidator.service';

@Injectable()
export class MemoryConsolidatorCron {
  private readonly logger = new Logger(MemoryConsolidatorCron.name);

  constructor(private readonly consolidator: MemoryConsolidatorService) {}

  /**
   * 每天凌晨 4 点（UTC）跑一次。错峰其他 cron（router rollup 1h、ops digest Monday 9am、alert purge 3am）。
   * 4 点 UTC = 北京中午 12 点 / SF 凌晨 8 点 —— 都是低峰期。
   */
  @Cron('0 4 * * *', { name: 'memory_consolidation_daily', timeZone: 'UTC' })
  async daily() {
    try {
      const r = await this.consolidator.runAll();
      this.logger.log(`memory consolidation: tenantsProcessed=${r.tenantsProcessed} memoriesAdded=${r.memoriesAdded}`);
    } catch (e: any) {
      this.logger.error(`consolidation failed: ${e.message}`);
    }
  }

  async runNow() {
    return this.consolidator.runAll();
  }
}
