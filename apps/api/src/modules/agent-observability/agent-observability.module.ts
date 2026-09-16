import { Module } from '@nestjs/common';
import { AgentObservabilityController } from './agent-observability.controller';
import { TraceRecorderService } from './trace-recorder.service';

/**
 * AgentObservabilityModule —— Agent 可观测性套件
 *
 * 暴露 TraceRecorderService 让 AgentModule 注入到 AgentService，
 * 在每次 converse / 每次 tool_use 闭环时打点 AgentRunTrace + ToolCallSpan。
 */
@Module({
  controllers: [AgentObservabilityController],
  providers: [TraceRecorderService],
  exports: [TraceRecorderService],
})
export class AgentObservabilityModule {}
