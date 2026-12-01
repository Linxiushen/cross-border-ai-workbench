import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { GqlAwareThrottlerGuard } from './common/gql-aware-throttler.guard';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './common/prisma.module';
import { StorageModule } from './modules/storage/storage.module';
import { BrowserModule } from './modules/browser/browser.module';
import { CategoryResearchModule } from './modules/category-research/category-research.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { ImageModule } from './modules/image/image.module';
import { AssetModule } from './modules/asset/asset.module';
import { MCPModule } from './mcp/mcp.module';
import { McpServerModule } from './mcp/mcp-server.module';
import { AgentModule } from './modules/agent/agent.module';
import { WorkstationAppsModule } from './modules/workstation-apps/workstation-apps.module';
import { AuditModule } from './modules/audit/audit.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { MemoryModule } from './modules/memory/memory.module';
import { PaymentModule } from './modules/payment/payment.module';
import { BrandingModule } from './modules/branding/branding.module';
import { AmazonModule } from './modules/amazon/amazon.module';
import { TikTokModule } from './modules/tiktok/tiktok.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { OnboardingModule } from './modules/onboarding/onboarding.module';
import { PresenceModule } from './modules/presence/presence.module';
import { ImportModule } from './modules/import/import.module';
import { WorkflowModule } from './modules/workflow/workflow.module';
import { AppGraphQLModule } from './graphql/graphql.module';
import { EvalModule } from './modules/eval/eval.module';
import { DsarModule } from './modules/dsar/dsar.module';
import { SsoModule } from './modules/sso/sso.module';
import { BenchmarkModule } from './modules/benchmark/benchmark.module';
import { AttributionModule } from './modules/attribution/attribution.module';
import { SafetyModule } from './modules/safety/safety.module';
import { RouterModule } from './modules/router/router.module';
import { AdminModule } from './modules/admin/admin.module';
import { InviteModule } from './modules/invite/invite.module';
import { AffiliateModule } from './modules/affiliate/affiliate.module';
import { EmbeddingModule } from './modules/embedding/embedding.module';
import { QueueModule } from './modules/queue/queue.module';
import { WebhookModule } from './modules/webhook/webhook.module';
import { FlagModule } from './modules/flag/flag.module';
import { AlertModule } from './modules/alert/alert.module';
import { OpsDigestModule } from './modules/ops-digest/ops-digest.module';
import { RagModule } from './modules/rag/rag.module';
import { PromptModule } from './modules/prompt/prompt.module';
import { StructuredModule } from './modules/structured/structured.module';
import { WorkflowEngineModule } from './modules/workflow-engine/workflow-engine.module';
import { ScheduledTaskModule } from './modules/scheduled-task/scheduled-task.module';
import { AmazonSpApiModule } from './modules/amazon-sp-api/amazon-sp-api.module';
import { IngestionModule } from './modules/ingestion/ingestion.module';
import { StripeBillingModule } from './modules/stripe-billing/stripe-billing.module';
import { EmailCampaignModule } from './modules/email-campaign/email-campaign.module';
import { NotificationModule } from './modules/notification/notification.module';
import { PublishModule } from './modules/publish/publish.module';
import { ComplianceModule } from './modules/compliance/compliance.module';
import { PromptLabModule } from './modules/prompt-lab/prompt-lab.module';
import { GuardrailModule } from './modules/guardrail/guardrail.module';
import { SemanticCacheModule } from './modules/semantic-cache/semantic-cache.module';
import { KeywordIntelModule } from './modules/keyword-intel/keyword-intel.module';
import { ReviewMiningModule } from './modules/review-mining/review-mining.module';
import { PpcAutopilotModule } from './modules/ppc-autopilot/ppc-autopilot.module';
import { OpportunityFinderModule } from './modules/opportunity-finder/opportunity-finder.module';
import { ProfitPulseModule } from './modules/profit-pulse/profit-pulse.module';
import { OpsSnapshotModule } from './modules/ops-snapshot/ops-snapshot.module';
import { ListingStudioModule } from './modules/listing-studio/listing-studio.module';
import { AgentObservabilityModule } from './modules/agent-observability/agent-observability.module';
import { ToolCatalogModule } from './modules/tool-catalog/tool-catalog.module';
import { CustomMcpModule } from './modules/custom-mcp/custom-mcp.module';
import { McpClientModule } from './modules/mcp-client/mcp-client.module';
import { SshModule } from './modules/ssh/ssh.module';
import { SkillsModule } from './modules/skills/skills.module';
import { MarketplaceModule } from './modules/marketplace/marketplace.module';
import { ChatReceiverModule } from './modules/chat-receiver/chat-receiver.module';
import { ApiTokenModule } from './modules/api-token/api-token.module';
import { SearchModule } from './modules/search/search.module';
import { WebSearchModule } from './modules/web-search/web-search.module';
import { HelpCenterModule } from './modules/help-center/help-center.module';
import { StatusModule } from './modules/status/status.module';
import { ApprovalModule } from './modules/approval/approval.module';
import { ByokModule } from './modules/byok/byok.module';
import { ModelGatewayModule } from './modules/model-gateway/model-gateway.module';
import { InformationModule } from './modules/information/information.module';
import { BudgetModule } from './modules/budget/budget.module';
import { A2aModule } from './modules/a2a/a2a.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { QuotaModule } from './common/quota/quota.module';
import { TracingModule } from './common/tracing/tracing.module';
import { HealthController } from './health.controller';
import { PinoLoggerModule } from './common/logger.config';
import { RequestIdMiddleware } from './common/request-id.middleware';
import { env } from './common/env';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '.env.gateway'] }),
    PinoLoggerModule,
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const e = env();
        return [{ ttl: e.RATE_LIMIT_TTL_MS, limit: e.RATE_LIMIT_MAX }];
      },
    }),
    PrismaModule,
    StorageModule,
    BrowserModule,
    CategoryResearchModule,
    AuthModule,
    BillingModule,
    ImageModule,
    AssetModule,
    MCPModule,
    McpServerModule,
    AgentModule,
    WorkstationAppsModule,
    AuditModule,
    MetricsModule,
    MemoryModule,
    PaymentModule,
    BrandingModule,
    AmazonModule,
    TikTokModule,
    AnalyticsModule,
    OnboardingModule,
    PresenceModule,
    ImportModule,
    WorkflowModule,
    AppGraphQLModule,
    EvalModule,
    DsarModule,
    SsoModule,
    BenchmarkModule,
    AttributionModule,
    SafetyModule,
    RouterModule,
    AdminModule,
    InviteModule,
    AffiliateModule,
    AlertModule,
    EmbeddingModule,
    QueueModule,
    WebhookModule,
    FlagModule,
    OpsDigestModule,
    RagModule,
    PromptModule,
    StructuredModule,
    WorkflowEngineModule,
    ScheduledTaskModule,
    AmazonSpApiModule,
    IngestionModule,
    StripeBillingModule,
    EmailCampaignModule,
    NotificationModule,
    PublishModule,
    ComplianceModule,
    PromptLabModule,
    GuardrailModule,
    SemanticCacheModule,
    KeywordIntelModule,
    ReviewMiningModule,
    PpcAutopilotModule,
    OpportunityFinderModule,
    ProfitPulseModule,
    OpsSnapshotModule,
    ListingStudioModule,
    AgentObservabilityModule,
    ToolCatalogModule,
    CustomMcpModule,
    McpClientModule,
    SshModule,
    SkillsModule,
    MarketplaceModule,
    ChatReceiverModule,
    ApiTokenModule,
    SearchModule,
    WebSearchModule,
    HelpCenterModule,
    StatusModule,
    ApprovalModule,
    ByokModule,
    ModelGatewayModule,
    InformationModule,
    BudgetModule,
    A2aModule,
    IdempotencyModule,
    QuotaModule,
    TracingModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: GqlAwareThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
