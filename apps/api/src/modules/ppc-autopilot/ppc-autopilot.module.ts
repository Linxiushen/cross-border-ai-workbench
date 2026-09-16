import { Module } from '@nestjs/common';
import { PpcAutopilotController } from './ppc-autopilot.controller';
import { PpcAutopilotService } from './ppc-autopilot.service';

/**
 * PpcAutopilotModule — PPC 自动驾驶 (Goal-Driven Bidder + Negative-Term Harvester).
 *
 * 通过 LLM 把"自然语言目标 + 护栏"转成确定性出价决策；高风险变动走 agent 审批闸。
 * PrismaService 来自全局 PrismaModule；StructuredOutputService 来自 @Global StructuredModule。
 */
@Module({
  controllers: [PpcAutopilotController],
  providers: [PpcAutopilotService],
  exports: [PpcAutopilotService],
})
export class PpcAutopilotModule {}
