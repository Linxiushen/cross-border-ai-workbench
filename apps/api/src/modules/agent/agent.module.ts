import { Module, Logger } from '@nestjs/common';
import { AgentController, AgentAdminController } from './agent.controller';
import { AgentService } from './agent.service';
import { AdminGuard } from '../admin/admin.guard';
import { AGENT_RUNTIME } from './runtime/agent-runtime.interface';
import { MockAgentRuntime } from './runtime/mock-agent.runtime';
import { AnthropicAgentRuntime } from './runtime/anthropic-agent.runtime';
import { ReflexionService } from './runtime/reflexion.service';
import { GroundingJudgeService } from './runtime/grounding-judge.service';
import { ContextCompactorService } from './runtime/context-compactor.service';
import { ConversationBudgetService } from './runtime/conversation-budget.service';
import { ApprovalService } from './runtime/approval.service';
import { SpeculativeToolService } from './runtime/speculative-exec.service';
import { ToolRecoveryService } from './runtime/tool-recovery.service';
import { ToolChainService } from './runtime/tool-chain.service';
import { PlannerService } from './runtime/planner.service';
import { PlaybookService } from './runtime/playbook.service';
import { ToolPrunerService } from './runtime/tool-pruner.service';
import { PlanStepRollupService } from './runtime/plan-step-rollup.service';
import { DynamicToolsService } from './runtime/dynamic-tools.service';
import { MCPModule } from '../../mcp/mcp.module';
import { AgentObservabilityModule } from '../agent-observability/agent-observability.module';
import { ByokModule } from '../byok/byok.module';
import { BillingModule } from '../billing/billing.module';
import { CustomMcpModule } from '../custom-mcp/custom-mcp.module';
import { McpClientModule } from '../mcp-client/mcp-client.module';

@Module({
  imports: [MCPModule, AgentObservabilityModule, ByokModule, BillingModule, CustomMcpModule, McpClientModule],
  controllers: [AgentController, AgentAdminController],
  providers: [
    AgentService,
    AdminGuard,
    MockAgentRuntime,
    AnthropicAgentRuntime,
    ReflexionService,
    GroundingJudgeService,
    ContextCompactorService,
    ConversationBudgetService,
    ApprovalService,
    SpeculativeToolService,
    ToolRecoveryService,
    ToolChainService,
    PlannerService,
    PlaybookService,
    ToolPrunerService,
    PlanStepRollupService,
    DynamicToolsService,
    {
      provide: AGENT_RUNTIME,
      useFactory: (mock: MockAgentRuntime, anthropic: AnthropicAgentRuntime) => {
        const choice = process.env.AGENT_RUNTIME || 'mock';
        Logger.log(`Using agent runtime: ${choice}`, 'AgentModule');
        if (choice === 'anthropic' && process.env.ANTHROPIC_API_KEY) return anthropic;
        if (choice === 'anthropic') {
          Logger.warn('AGENT_RUNTIME=anthropic but ANTHROPIC_API_KEY missing, falling back to mock', 'AgentModule');
        }
        return mock;
      },
      inject: [MockAgentRuntime, AnthropicAgentRuntime],
    },
  ],
  exports: [AgentService],
})
export class AgentModule {}
