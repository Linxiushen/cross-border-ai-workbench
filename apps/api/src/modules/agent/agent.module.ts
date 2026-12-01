import { Module, Logger } from '@nestjs/common';
import { AgentController, AgentAdminController } from './agent.controller';
import { AgentService } from './agent.service';
import { agentRuntimeChoice } from '../../common/env';
import { AdminGuard } from '../admin/admin.guard';
import { AGENT_RUNTIME } from './runtime/agent-runtime.interface';
import { MockAgentRuntime } from './runtime/mock-agent.runtime';
import { AnthropicAgentRuntime } from './runtime/anthropic-agent.runtime';
import { GatewayAgentRuntime } from './runtime/gateway-agent.runtime';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';
import { ReflexionService } from './runtime/reflexion.service';
import { GroundingJudgeService } from './runtime/grounding-judge.service';
import { ConversationBudgetService } from './runtime/conversation-budget.service';
import { ApprovalService } from './runtime/approval.service';
import { AgentRunLeaseModule } from './runtime/agent-run-lease.module';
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
import { AgentCapabilitiesService } from '../agent-capabilities/agent-capabilities.service';
import { WorkstationProjectsModule } from '../workstation-projects/workstation-projects.module';

@Module({
  imports: [MCPModule, AgentObservabilityModule, ByokModule, BillingModule, CustomMcpModule, McpClientModule, ModelGatewayModule, WorkstationProjectsModule, AgentRunLeaseModule],
  controllers: [AgentController, AgentAdminController],
  providers: [
    AgentService,
    AgentCapabilitiesService,
    AdminGuard,
    MockAgentRuntime,
    AnthropicAgentRuntime,
    GatewayAgentRuntime,
    ReflexionService,
    GroundingJudgeService,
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
      useFactory: (mock: MockAgentRuntime, anthropic: AnthropicAgentRuntime, gateway: GatewayAgentRuntime) => {
        const choice = agentRuntimeChoice();
        Logger.log(`Using agent runtime: ${choice}`, 'AgentModule');
        // Tenant BYOK is resolved per request, so no global key is required here.
        const fallback = choice === 'anthropic' ? anthropic : mock;
        return {
          name: fallback.name,
          converse: (req: import('./runtime/agent-runtime.interface').AgentTurnRequest) =>
            req.connectionId ? gateway.converse(req) : fallback.converse(req),
        };
      },
      inject: [MockAgentRuntime, AnthropicAgentRuntime, GatewayAgentRuntime],
    },
  ],
  exports: [AgentService, AgentCapabilitiesService],
})
export class AgentModule {}
