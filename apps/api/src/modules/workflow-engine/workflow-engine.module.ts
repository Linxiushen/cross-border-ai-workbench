import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { WorkflowService } from './workflow.service';
import { WorkflowExecutorService } from './executor.service';
import { ActionRegistryService } from './action-registry.service';
import { WorkflowValidatorService } from './workflow-validator.service';
import { WorkflowController } from './workflow.controller';
import { WorkflowReplayController } from './replay.controller';
import { WorkflowScheduler } from './scheduler.cron';
import { HttpRequestAction } from './actions/http-request.action';
import { SleepAction } from './actions/sleep.action';
import { TransformAction } from './actions/transform.action';
import { BranchAction } from './actions/branch.action';
import {
  ImageGenerateAction,
  ListingGenerateAction,
  KnowledgeSearchAction,
  MemorySaveAction,
} from './actions/tool-call.action';
import { EmailSendAction, WebhookEmitAction } from './actions/email-webhook.action';
import {
  SwitchAction, FilterAction, MapExprAction, AggregateAction, SetVarsAction, TemplateAction, AssertAction,
} from './actions/data-ops.action';
import {
  LlmClassifyAction, LlmExtractAction, LlmScoreAction, LlmGenerateAction, CriticAction, SummarizeAction,
} from './actions/llm.action';
import { ToolDispatcherService } from './agent/tool-dispatcher.service';
import { AgentLoopAction } from './agent/agent-loop.action';
import { PlannerAction } from './agent/planner.action';
import { RouterAction } from './agent/router.action';
import { ReflectAction } from './agent/reflect.action';
import { AgentConverseAction } from './agent/converse.action';
import { AmazonSyncOrdersAction, AmazonSyncInventoryAction, AmazonPullReportAction } from './actions/amazon.action';
import { KeywordReverseAsinAction } from './actions/keyword-intel.action';
import { ReviewMineAction } from './actions/review-mining.action';
import { PpcAutopilotTickAction } from './actions/ppc-autopilot.action';
import { OpportunityScanAction } from './actions/opportunity-finder.action';
import { ProfitRollupAction } from './actions/profit-pulse.action';
import { ListingAuditAction } from './actions/listing-studio.action';
import { TemplateRegistryService } from './templates/template-registry.service';
import { TemplateController } from './templates/template-controller';
// Stream F — Analytics + Alert rules
import { WorkflowAnalyticsService } from './analytics/analytics.service';
import { WorkflowAnalyticsController } from './analytics/analytics.controller';
import { WorkflowAlertRuleService } from './alerts/alert-rule.service';
import { WorkflowAlertRuleController } from './alerts/alert-rule.controller';
import { WorkflowAlertEvaluatorCron } from './alerts/alert-evaluator.cron';
// Stream A — signal bus, DLQ, control-flow & sub-workflow nodes
import { WorkflowSignalBus } from './signals/signal-bus.service';
import { WorkflowSignalController } from './signals/signal.controller';
import { WorkflowDlqService } from './retry/dlq.service';
import { WorkflowDlqController } from './retry/dlq.controller';
import { TryCatchAction, ThrowAction } from './actions/control-flow.action';
import { CallWorkflowAction } from './actions/subworkflow.action';
import { WaitEventAction } from './actions/wait-event.action';
// Stream B — Triggers: inbound webhooks + event-bus subscribe + cross-workflow management
import { WebhookReceiverController } from './triggers/webhook-receiver.controller';
import { TriggerManagementController } from './triggers/trigger-management.controller';
import { EventSubscriberService } from './triggers/event-subscriber.service';
// Stream D — Live run-stream: per-runId event bus + SSE controller
import { RunEventBus } from './run-stream/run-event-bus';
import { WorkflowRunStreamController } from './run-stream/run-stream.controller';
import { ModelGatewayModule } from '../model-gateway/model-gateway.module';

@Global()
@Module({
  imports: [
    ModelGatewayModule,
    // Stream D — JwtService is injected by WorkflowRunStreamController to
    // verify ?access_token query param tokens (browser EventSource cannot
    // set Authorization headers). Mirrors NotificationModule.
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    }),
  ],
  controllers: [
    // IMPORTANT: child controllers with static path prefixes (e.g. `/templates`,
    // `/runs/:runId`, `/dlq`, `/alert-rules`) MUST be registered BEFORE
    // WorkflowController, otherwise Express's first-match-wins routing pins
    // `GET /workflow-engine/:id` ahead of `GET /workflow-engine/templates` and
    // every static path gets swallowed as a workflow id lookup.
    TemplateController,
    WorkflowReplayController,
    WorkflowAnalyticsController,
    WorkflowAlertRuleController,
    WorkflowSignalController,
    WorkflowDlqController,
    // Stream B — must come BEFORE WorkflowController so `/workflow-engine/hooks/:token`
    // and `/workflow-engine/triggers` aren't swallowed by WorkflowController's
    // `@Get(':id')` catchall.
    WebhookReceiverController,
    TriggerManagementController,
    // Stream D — same rule: `/workflow-engine/runs/:runId/stream` must beat
    // `/workflow-engine/:id` in route registration order.
    WorkflowRunStreamController,
    WorkflowController,
  ],
  providers: [
    WorkflowService,
    WorkflowExecutorService,
    ActionRegistryService,
    WorkflowValidatorService,
    WorkflowScheduler,
    HttpRequestAction,
    SleepAction,
    TransformAction,
    BranchAction,
    ImageGenerateAction,
    ListingGenerateAction,
    KnowledgeSearchAction,
    MemorySaveAction,
    EmailSendAction,
    WebhookEmitAction,
    SwitchAction,
    FilterAction,
    MapExprAction,
    AggregateAction,
    SetVarsAction,
    TemplateAction,
    AssertAction,
    LlmClassifyAction,
    LlmExtractAction,
    LlmScoreAction,
    LlmGenerateAction,
    CriticAction,
    SummarizeAction,
    ToolDispatcherService,
    AgentLoopAction,
    PlannerAction,
    RouterAction,
    ReflectAction,
    AgentConverseAction,
    AmazonSyncOrdersAction,
    AmazonSyncInventoryAction,
    AmazonPullReportAction,
    KeywordReverseAsinAction,
    ReviewMineAction,
    PpcAutopilotTickAction,
    OpportunityScanAction,
    ProfitRollupAction,
    ListingAuditAction,
    TemplateRegistryService,
    WorkflowAnalyticsService,
    WorkflowAlertRuleService,
    WorkflowAlertEvaluatorCron,
    WorkflowSignalBus,
    WorkflowDlqService,
    TryCatchAction,
    ThrowAction,
    CallWorkflowAction,
    WaitEventAction,
    // Stream B — event-bus subscriber boots on module init, listens for
    // opportunity.scan.done / review.created / order.placed / notification.created.
    EventSubscriberService,
    // Stream D — singleton per-runId pub-sub with replay buffer, injected
    // into WorkflowExecutorService so each node emits live events to SSE.
    RunEventBus,
  ],
  exports: [
    WorkflowService,
    WorkflowExecutorService,
    ActionRegistryService,
    WorkflowValidatorService,
    TemplateRegistryService,
    WorkflowAnalyticsService,
    WorkflowAlertRuleService,
    WorkflowSignalBus,
    WorkflowDlqService,
    RunEventBus,
  ],
})
export class WorkflowEngineModule {}
