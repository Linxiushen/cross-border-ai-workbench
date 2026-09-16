import { Global, Module, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPRegistry } from './mcp.registry';
import { ToolCacheService } from './tool-cache.service';
import { MCPToolDispatcherService } from './dispatcher/mcp-tool-dispatcher.service';
import { ToolCacheAdminController } from './tool-cache.controller';
import { AdminGuard } from '../modules/admin/admin.guard';
import { ImageGenerationTool } from './tools/image-generation.tool';
import { ListingGenerationTool } from './tools/listing-generation.tool';
import { ProductResearchTool } from './tools/product-research.tool';
import { MemorySaveTool, MemoryRecallTool } from './tools/memory.tool';
import { SubagentService } from './tools/subagent.service';
import { SpawnSubagentTool } from './tools/spawn-subagent.tool';
import { KeywordMiningTool } from './tools/keyword-mining.tool';
import { AdOptimizeTool } from './tools/ad-optimize.tool';
import { ReviewSummaryTool } from './tools/review-summary.tool';
import { CompetitorCompareTool } from './tools/competitor-compare.tool';
import { InventoryForecastTool } from './tools/inventory-forecast.tool';
import { ScratchpadWriteTool, ScratchpadReadTool } from './tools/scratchpad.tool';
import { ScratchpadService } from '../modules/agent/runtime/scratchpad.service';
import { KnowledgeSearchTool } from './tools/knowledge-search.tool';
import { KeywordReverseAsinTool } from './tools/keyword-intel';
import { ReviewMineTool } from './tools/review-mining';
import { PpcAutopilotTickTool } from './tools/ppc-autopilot';
import { OpportunityScanTool } from './tools/opportunity-finder';
import { SkuProfitExplainTool } from './tools/profit-pulse';
import { ListingAuditTool } from './tools/listing-studio';
import { WebSearchTool } from './tools/web-search.tool';
import { ECOMMERCE_PRO_TOOLS } from './tools/ecommerce-pro';
import { ECOMMERCE_PRO_TOOLS_2 } from './tools/ecommerce-pro-2';
import { ECOMMERCE_PRO_TOOLS_3 } from './tools/ecommerce-pro-3';
import { ECOMMERCE_LOOP_TOOLS } from './tools/ecommerce-loop';
import { VOC_TOOLS } from './tools/voc.tool';
import { MULTI_AGENT_TOOLS } from './tools/multi-agent.tool';
import { ECOMMERCE_PRO_TOOLS_4 } from './tools/ecommerce-pro-4';
import { REASONING_TOOLS } from './tools/reasoning-tools';
import { DATA_FILE_TOOLS } from './tools/data-file.tool';
import { DATA_FILE_COMPARE_TOOLS } from './tools/data-file-compare.tool';
import { EXPORT_TOOLS } from './tools/export.tool';
import { COMPETITOR_URL_TOOLS } from './tools/competitor-url.tool';
import { SCHEDULED_TASK_TOOLS } from './tools/scheduled-task.tool';
import { CHART_TOOLS } from './tools/chart.tool';
import { EXPERIMENT_TOOLS } from './tools/experiment.tool';
import { REPORT_TOOLS } from './tools/report.tool';
import { QWEN_MEDIA_TOOLS } from './tools/qwen-media.tool';
import { BROWSER_TOOLS } from './tools/browser.tool';
import { CATEGORY_RESEARCH_TOOLS } from './tools/category-research.tool';
import { SSH_TOOLS } from './tools/ssh.tool';
import { ImageModule } from '../modules/image/image.module';
import { BillingModule } from '../modules/billing/billing.module';
import { OpportunityFinderModule } from '../modules/opportunity-finder/opportunity-finder.module';
import { ListingStudioModule } from '../modules/listing-studio/listing-studio.module';
import { CategoryResearchModule } from '../modules/category-research/category-research.module';
import { SshModule } from '../modules/ssh/ssh.module';

@Global()
@Module({
  imports: [ImageModule, BillingModule, OpportunityFinderModule, ListingStudioModule, CategoryResearchModule, SshModule],
  controllers: [ToolCacheAdminController],
  providers: [
    MCPRegistry,
    ToolCacheService,
    MCPToolDispatcherService,
    AdminGuard,
    ImageGenerationTool,
    ListingGenerationTool,
    ProductResearchTool,
    MemorySaveTool,
    MemoryRecallTool,
    SubagentService,
    SpawnSubagentTool,
    KeywordMiningTool,
    AdOptimizeTool,
    ReviewSummaryTool,
    CompetitorCompareTool,
    InventoryForecastTool,
    ScratchpadService,
    ScratchpadWriteTool,
    ScratchpadReadTool,
    KnowledgeSearchTool,
    KeywordReverseAsinTool,
    ReviewMineTool,
    PpcAutopilotTickTool,
    OpportunityScanTool,
    SkuProfitExplainTool,
    ListingAuditTool,
    WebSearchTool,
    ...ECOMMERCE_PRO_TOOLS,
    ...ECOMMERCE_PRO_TOOLS_2,
    ...ECOMMERCE_PRO_TOOLS_3,
    ...ECOMMERCE_LOOP_TOOLS,
    ...VOC_TOOLS,
    ...MULTI_AGENT_TOOLS,
    ...ECOMMERCE_PRO_TOOLS_4,
    ...REASONING_TOOLS,
    ...DATA_FILE_TOOLS,
    ...DATA_FILE_COMPARE_TOOLS,
    ...EXPORT_TOOLS,
    ...COMPETITOR_URL_TOOLS,
    ...SCHEDULED_TASK_TOOLS,
    ...CHART_TOOLS,
    ...EXPERIMENT_TOOLS,
    ...REPORT_TOOLS,
    ...QWEN_MEDIA_TOOLS,
    ...BROWSER_TOOLS,
    ...CATEGORY_RESEARCH_TOOLS,
    ...SSH_TOOLS,
  ],
  exports: [MCPRegistry, SubagentService, ToolCacheService, MCPToolDispatcherService, ScratchpadService],
})
export class MCPModule implements OnModuleInit {
  constructor(
    private readonly registry: MCPRegistry,
    private readonly imageGen: ImageGenerationTool,
    private readonly listingGen: ListingGenerationTool,
    private readonly productResearch: ProductResearchTool,
    private readonly memorySave: MemorySaveTool,
    private readonly memoryRecall: MemoryRecallTool,
    private readonly spawnSubagent: SpawnSubagentTool,
    private readonly keywordMining: KeywordMiningTool,
    private readonly adOptimize: AdOptimizeTool,
    private readonly reviewSummary: ReviewSummaryTool,
    private readonly competitorCompare: CompetitorCompareTool,
    private readonly inventoryForecast: InventoryForecastTool,
    private readonly scratchpadWrite: ScratchpadWriteTool,
    private readonly scratchpadRead: ScratchpadReadTool,
    private readonly knowledgeSearch: KnowledgeSearchTool,
    private readonly keywordReverseAsin: KeywordReverseAsinTool,
    private readonly reviewMine: ReviewMineTool,
    private readonly ppcAutopilotTick: PpcAutopilotTickTool,
    private readonly opportunityScan: OpportunityScanTool,
    private readonly skuProfitExplain: SkuProfitExplainTool,
    private readonly listingAudit: ListingAuditTool,
    private readonly webSearch: WebSearchTool,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit() {
    this.registry.register(this.imageGen);
    this.registry.register(this.listingGen);
    this.registry.register(this.productResearch);
    this.registry.register(this.memorySave);
    this.registry.register(this.memoryRecall);
    this.registry.register(this.spawnSubagent);
    this.registry.register(this.keywordMining);
    this.registry.register(this.adOptimize);
    this.registry.register(this.reviewSummary);
    this.registry.register(this.competitorCompare);
    this.registry.register(this.inventoryForecast);
    this.registry.register(this.scratchpadWrite);
    this.registry.register(this.scratchpadRead);
    this.registry.register(this.knowledgeSearch);
    this.registry.register(this.keywordReverseAsin);
    this.registry.register(this.reviewMine);
    this.registry.register(this.ppcAutopilotTick);
    this.registry.register(this.opportunityScan);
    this.registry.register(this.skuProfitExplain);
    this.registry.register(this.listingAudit);
    this.registry.register(this.webSearch);
    // 专业跨境电商子工具(三批共 35 个)+ Qwen 媒体能力(视频/图像编辑/视觉理解)
    // + 浏览器自动化(computer-use:导航/点击/输入/截图/快照/关闭)。
    for (const ToolClass of [
      ...ECOMMERCE_PRO_TOOLS,
      ...ECOMMERCE_PRO_TOOLS_2,
      ...ECOMMERCE_PRO_TOOLS_3,
      ...ECOMMERCE_LOOP_TOOLS,
      ...VOC_TOOLS,
      ...MULTI_AGENT_TOOLS,
      ...ECOMMERCE_PRO_TOOLS_4,
      ...REASONING_TOOLS,
      ...DATA_FILE_TOOLS,
      ...DATA_FILE_COMPARE_TOOLS,
      ...EXPORT_TOOLS,
      ...COMPETITOR_URL_TOOLS,
      ...SCHEDULED_TASK_TOOLS,
      ...CHART_TOOLS,
      ...EXPERIMENT_TOOLS,
      ...REPORT_TOOLS,
      ...QWEN_MEDIA_TOOLS,
      ...BROWSER_TOOLS,
      ...CATEGORY_RESEARCH_TOOLS,
      ...SSH_TOOLS,
    ]) {
      this.registry.register(this.moduleRef.get(ToolClass, { strict: false }));
    }
  }
}
