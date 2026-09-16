import { Module } from '@nestjs/common';
import { ProfitPulseController } from './profit-pulse.controller';
import { ProfitPulseService } from './profit-pulse.service';

/**
 * ProfitPulseModule —— 利润脉搏 / Per-SKU True-Profit & Anomaly Dashboard
 *
 * 依赖:
 *   - PrismaModule (@Global)         —— 读 AmazonOrderItem / AmazonInventoryItem / AmazonAdCampaign,
 *                                       写 SkuCostProfile / SkuProfitSnapshot / ProfitAnomaly
 *   - StructuredModule (@Global)    —— 反常诊断由 LLM 写 root-cause 叙事
 */
@Module({
  controllers: [ProfitPulseController],
  providers: [ProfitPulseService],
  exports: [ProfitPulseService],
})
export class ProfitPulseModule {}
