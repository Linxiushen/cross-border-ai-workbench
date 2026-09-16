import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { WorkflowAction, WorkflowNodeType } from './types';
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
// Stream A — durability & composition
import { TryCatchAction, ThrowAction } from './actions/control-flow.action';
import { CallWorkflowAction } from './actions/subworkflow.action';
import { WaitEventAction } from './actions/wait-event.action';

/**
 * ActionRegistry —— 单一查询入口，workflow executor 按 node.type 找对应 action 调用.
 * Boot 时把所有 @Injectable() action 注册进 map.
 */
@Injectable()
export class ActionRegistryService implements OnModuleInit {
  private readonly logger = new Logger(ActionRegistryService.name);
  private readonly actions = new Map<WorkflowNodeType, WorkflowAction>();

  constructor(
    private readonly http: HttpRequestAction,
    private readonly sleep: SleepAction,
    private readonly transform: TransformAction,
    private readonly branch: BranchAction,
    private readonly imageGen: ImageGenerateAction,
    private readonly listingGen: ListingGenerateAction,
    private readonly knowledgeSearch: KnowledgeSearchAction,
    private readonly memorySave: MemorySaveAction,
    private readonly emailSend: EmailSendAction,
    private readonly webhookEmit: WebhookEmitAction,
    private readonly sw: SwitchAction,
    private readonly filter: FilterAction,
    private readonly mapExpr: MapExprAction,
    private readonly aggregate: AggregateAction,
    private readonly setVars: SetVarsAction,
    private readonly template: TemplateAction,
    private readonly assert: AssertAction,
    private readonly llmClassify: LlmClassifyAction,
    private readonly llmExtract: LlmExtractAction,
    private readonly llmScore: LlmScoreAction,
    private readonly llmGenerate: LlmGenerateAction,
    private readonly critic: CriticAction,
    private readonly summarize: SummarizeAction,
    private readonly agentLoop: AgentLoopAction,
    private readonly planner: PlannerAction,
    private readonly router: RouterAction,
    private readonly reflect: ReflectAction,
    private readonly agentConverse: AgentConverseAction,
    private readonly amazonSyncOrders: AmazonSyncOrdersAction,
    private readonly amazonSyncInventory: AmazonSyncInventoryAction,
    private readonly amazonPullReport: AmazonPullReportAction,
    private readonly keywordReverseAsin: KeywordReverseAsinAction,
    private readonly reviewMine: ReviewMineAction,
    private readonly ppcAutopilotTick: PpcAutopilotTickAction,
    private readonly opportunityScan: OpportunityScanAction,
    private readonly profitRollup: ProfitRollupAction,
    private readonly listingAudit: ListingAuditAction,
    private readonly tryCatch: TryCatchAction,
    private readonly throwAction: ThrowAction,
    private readonly callWorkflow: CallWorkflowAction,
    private readonly waitEvent: WaitEventAction,
  ) {}

  onModuleInit() {
    const all: WorkflowAction[] = [
      this.http,
      this.sleep,
      this.transform,
      this.branch,
      this.imageGen,
      this.listingGen,
      this.knowledgeSearch,
      this.memorySave,
      this.emailSend,
      this.webhookEmit,
      this.sw,
      this.filter,
      this.mapExpr,
      this.aggregate,
      this.setVars,
      this.template,
      this.assert,
      this.llmClassify,
      this.llmExtract,
      this.llmScore,
      this.llmGenerate,
      this.critic,
      this.summarize,
      this.agentLoop,
      this.planner,
      this.router,
      this.reflect,
      this.agentConverse,
      this.amazonSyncOrders,
      this.amazonSyncInventory,
      this.amazonPullReport,
      this.keywordReverseAsin,
      this.reviewMine,
      this.ppcAutopilotTick,
      this.opportunityScan,
      this.profitRollup,
      this.listingAudit,
      this.tryCatch,
      this.throwAction,
      this.callWorkflow,
      this.waitEvent,
    ];
    for (const a of all) this.actions.set(a.type, a);
    // manual_input / noop / parallel_map / loop_until 由 executor 特殊处理(不在此注册)
    this.logger.log(`registered ${this.actions.size} workflow actions: ${Array.from(this.actions.keys()).join(', ')}`);
  }

  get(type: WorkflowNodeType): WorkflowAction | undefined {
    return this.actions.get(type);
  }

  /** List for UI builder: action catalog */
  list(): WorkflowAction[] {
    return Array.from(this.actions.values());
  }
}
