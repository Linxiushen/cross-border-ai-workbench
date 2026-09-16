import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { OpportunityFinderController } from './opportunity-finder.controller';
import { OpportunityFinderSseController } from './opportunity-finder-sse.controller';
import { OpportunityFinderService } from './opportunity-finder.service';
import { OpportunityPipelineService } from './agentic/opportunity-pipeline.service';
import { OpportunityPipelineBusProvider } from './agentic/pipeline-events';
import { AgentObservabilityModule } from '../agent-observability/agent-observability.module';

/**
 * Opportunity Finder (选品机会发现) — 端到端的 niche/机会发现 +
 * LLM 评分 + brief 生成 + 一键加入 Watchlist。
 *
 * Providers:
 *  - OpportunityFinderService          : the public service used by the controller
 *  - OpportunityPipelineService        : 7-stage agentic pipeline (Stream B)
 *  - OpportunityPipelineBusProvider    : in-process SSE event bus + replay buffer
 *
 * PrismaService / StructuredOutputService 都是 @Global，无需在此 imports.
 * AgentObservabilityModule is imported so TraceRecorderService is resolvable from
 * inside the pipeline (each stage opens/closes a span for cost+timing).
 *
 * JwtModule 在这里注册是给 OpportunityFinderSseController 用的:
 *   浏览器 EventSource 不能加 Authorization header,SSE 路由要在方法体内
 *   手动用 JwtService 解 ?access_token= 兜底 — 与 NotificationSseController 同套路.
 */
@Module({
  imports: [
    AgentObservabilityModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    }),
  ],
  controllers: [OpportunityFinderController, OpportunityFinderSseController],
  providers: [
    OpportunityFinderService,
    OpportunityPipelineService,
    OpportunityPipelineBusProvider,
  ],
  exports: [
    OpportunityFinderService,
    OpportunityPipelineService,
    OpportunityPipelineBusProvider,
  ],
})
export class OpportunityFinderModule {}
