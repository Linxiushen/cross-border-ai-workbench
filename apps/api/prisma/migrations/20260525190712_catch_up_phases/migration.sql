-- CreateEnum
CREATE TYPE "JobQueueStatus" AS ENUM ('pending', 'running', 'done', 'failed', 'dead');

-- CreateEnum
CREATE TYPE "WebhookStatus" AS ENUM ('active', 'paused', 'failed');

-- CreateEnum
CREATE TYPE "FeatureFlagStatus" AS ENUM ('off', 'rollout', 'on');

-- CreateEnum
CREATE TYPE "ToolApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'expired');

-- CreateEnum
CREATE TYPE "WorkflowStatus" AS ENUM ('draft', 'active', 'paused', 'archived');

-- CreateEnum
CREATE TYPE "WorkflowRunStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'canceled', 'timeout');

-- CreateEnum
CREATE TYPE "WorkflowStepStatus" AS ENUM ('pending', 'running', 'succeeded', 'failed', 'skipped', 'retrying');

-- CreateEnum
CREATE TYPE "TriggerKind" AS ENUM ('manual', 'cron', 'webhook', 'event', 'webhook_inbound');

-- CreateEnum
CREATE TYPE "AdCampaignStatus" AS ENUM ('enabled', 'paused', 'archived');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('requested', 'processing', 'done', 'failed', 'expired');

-- CreateEnum
CREATE TYPE "IngestionJobStatus" AS ENUM ('queued', 'fetching', 'parsing', 'chunking', 'embedding', 'done', 'failed');

-- CreateEnum
CREATE TYPE "PromptStatus" AS ENUM ('active', 'canary', 'archived');

-- CreateEnum
CREATE TYPE "StripeSubStatus" AS ENUM ('trialing', 'active', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('draft', 'open', 'paid', 'void', 'uncollectible');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('draft', 'scheduled', 'sending', 'sent', 'paused', 'failed');

-- CreateEnum
CREATE TYPE "SendStatus" AS ENUM ('queued', 'sent', 'delivered', 'opened', 'clicked', 'bounced', 'failed', 'unsubscribed');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('info', 'success', 'warning', 'error', 'campaign', 'workflow', 'billing', 'system');

-- CreateEnum
CREATE TYPE "PublishChannel" AS ENUM ('amazon', 'shopify', 'tiktok', 'ebay', 'walmart');

-- CreateEnum
CREATE TYPE "PublishStatus" AS ENUM ('draft', 'validating', 'queued', 'publishing', 'published', 'failed', 'partial');

-- CreateEnum
CREATE TYPE "ComplianceDsarType" AS ENUM ('export', 'delete', 'rectify');

-- CreateEnum
CREATE TYPE "ComplianceDsarStatus" AS ENUM ('received', 'verifying', 'processing', 'completed', 'rejected');

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "forked_at_message_id" UUID,
ADD COLUMN     "parent_conversation_id" UUID,
ADD COLUMN     "working_memory" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "user_memories" ADD COLUMN     "embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[];

-- CreateTable
CREATE TABLE "job_queue" (
    "id" BIGSERIAL NOT NULL,
    "queue" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "JobQueueStatus" NOT NULL DEFAULT 'pending',
    "priority" INTEGER NOT NULL DEFAULT 50,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "last_error" TEXT,
    "run_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMP(3),
    "locked_by" TEXT,
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_queue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[],
    "status" "WebhookStatus" NOT NULL DEFAULT 'active',
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "last_success_at" TIMESTAMP(3),
    "last_failure_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" BIGSERIAL NOT NULL,
    "subscription_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "response_status" INTEGER,
    "response_body" TEXT,
    "signature" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "succeeded_at" TIMESTAMP(3),

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "key" TEXT NOT NULL,
    "description" TEXT,
    "status" "FeatureFlagStatus" NOT NULL DEFAULT 'off',
    "rollout_pct" INTEGER NOT NULL DEFAULT 0,
    "targeting" JSONB NOT NULL DEFAULT '{}',
    "variants" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "salt" TEXT NOT NULL DEFAULT '',
    "metrics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiment_results" (
    "id" BIGSERIAL NOT NULL,
    "flag_id" UUID NOT NULL,
    "event_key" TEXT NOT NULL,
    "computed_for" DATE NOT NULL,
    "window_days" INTEGER NOT NULL,
    "control" TEXT,
    "payload" JSONB NOT NULL,
    "total_users" INTEGER NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "experiment_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_usage" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID,
    "user_id" UUID,
    "conversation_id" UUID,
    "model" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "router_reason" TEXT,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "actual_usd_micro" BIGINT NOT NULL DEFAULT 0,
    "baseline_opus_usd_micro" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_usage_daily" (
    "id" BIGSERIAL NOT NULL,
    "day" DATE NOT NULL,
    "tenant_id" UUID,
    "tier" TEXT NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" BIGINT NOT NULL DEFAULT 0,
    "output_tokens" BIGINT NOT NULL DEFAULT 0,
    "actual_usd_micro" BIGINT NOT NULL DEFAULT 0,
    "baseline_opus_usd_micro" BIGINT NOT NULL DEFAULT 0,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_usage_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_logs" (
    "id" BIGSERIAL NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '{}',
    "sinks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sent" BOOLEAN NOT NULL DEFAULT false,
    "deduped" BOOLEAN NOT NULL DEFAULT false,
    "force" BOOLEAN NOT NULL DEFAULT false,
    "error_detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "llm_budgets" (
    "tenant_id" UUID NOT NULL,
    "soft_cap_usd" DOUBLE PRECISION NOT NULL,
    "hard_cap_usd" DOUBLE PRECISION,
    "notify_email" TEXT,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "llm_budgets_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "alert_silences" (
    "dedupe_key" TEXT NOT NULL,
    "reason" TEXT,
    "silenced_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_silences_pkey" PRIMARY KEY ("dedupe_key")
);

-- CreateTable
CREATE TABLE "tool_cache" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tool_name" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "output" JSONB NOT NULL,
    "artifacts" JSONB,
    "credits_saved" INTEGER NOT NULL DEFAULT 0,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "last_hit_at" TIMESTAMP(3),

    CONSTRAINT "tool_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_approval_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "tool_name" TEXT NOT NULL,
    "tool_use_id" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "reason" TEXT,
    "status" "ToolApprovalStatus" NOT NULL DEFAULT 'pending',
    "decided_by" UUID,
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_step_traces" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID,
    "user_id" UUID,
    "conversation_id" UUID NOT NULL,
    "step_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "intent" TEXT,
    "status" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_step_traces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_step_daily_p95" (
    "id" BIGSERIAL NOT NULL,
    "day" DATE NOT NULL,
    "tool_name" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "p50_ms" INTEGER NOT NULL,
    "p95_ms" INTEGER NOT NULL,
    "p99_ms" INTEGER NOT NULL,
    "max_ms" INTEGER NOT NULL,
    "avg_ms" INTEGER NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_step_daily_p95_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_docs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "title" TEXT NOT NULL,
    "source" TEXT,
    "uri" TEXT,
    "mime_type" TEXT,
    "tags" TEXT[],
    "chunk_count" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ready',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_docs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "WorkflowStatus" NOT NULL DEFAULT 'draft',
    "active_version" INTEGER NOT NULL DEFAULT 1,
    "last_run_at" TIMESTAMP(3),
    "last_run_status" "WorkflowRunStatus",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_versions" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "definition" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_triggers" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "kind" "TriggerKind" NOT NULL,
    "config" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_fire_at" TIMESTAMP(3),
    "last_fire_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_triggers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_runs" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "triggered_by" TEXT NOT NULL,
    "status" "WorkflowRunStatus" NOT NULL DEFAULT 'queued',
    "inputs" JSONB NOT NULL DEFAULT '{}',
    "outputs" JSONB,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_step_runs" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "node_id" TEXT NOT NULL,
    "node_type" TEXT NOT NULL,
    "status" "WorkflowStepStatus" NOT NULL DEFAULT 'pending',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "inputs" JSONB,
    "outputs" JSONB,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "duration_ms" INTEGER,

    CONSTRAINT "workflow_step_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "seller_id" TEXT NOT NULL,
    "marketplace_id" TEXT NOT NULL,
    "account_name" TEXT,
    "refresh_token" TEXT NOT NULL,
    "access_token" TEXT,
    "access_token_expires_at" TIMESTAMP(3),
    "region" TEXT NOT NULL DEFAULT 'NA',
    "lwa_client_id" TEXT,
    "last_sync_at" TIMESTAMP(3),
    "sync_status" TEXT NOT NULL DEFAULT 'idle',
    "sync_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "amazon_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_orders" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amazon_order_id" TEXT NOT NULL,
    "purchase_date" TIMESTAMP(3) NOT NULL,
    "last_update_date" TIMESTAMP(3) NOT NULL,
    "order_status" TEXT NOT NULL,
    "fulfillment_channel" TEXT,
    "buyer_email" TEXT,
    "buyer_name" TEXT,
    "shipping_address" JSONB,
    "items_count" INTEGER NOT NULL DEFAULT 0,
    "amount_cents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "marketplace_id" TEXT NOT NULL,
    "is_prime" BOOLEAN NOT NULL DEFAULT false,
    "is_business_order" BOOLEAN NOT NULL DEFAULT false,
    "raw_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "amazon_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "tax_cents" INTEGER NOT NULL DEFAULT 0,
    "shipping_cents" INTEGER NOT NULL DEFAULT 0,
    "promo_cents" INTEGER NOT NULL DEFAULT 0,
    "condition_id" TEXT,

    CONSTRAINT "amazon_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_inventory_items" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "asin" TEXT,
    "fnsku" TEXT,
    "product_name" TEXT,
    "condition_type" TEXT,
    "total_quantity" INTEGER NOT NULL DEFAULT 0,
    "fulfillable_quantity" INTEGER NOT NULL DEFAULT 0,
    "inbound_quantity" INTEGER NOT NULL DEFAULT 0,
    "reserved_quantity" INTEGER NOT NULL DEFAULT 0,
    "unsellable_quantity" INTEGER NOT NULL DEFAULT 0,
    "marketplace_id" TEXT NOT NULL,
    "last_updated_at" TIMESTAMP(3) NOT NULL,
    "raw_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "amazon_inventory_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_ad_campaigns" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amazon_campaign_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "campaign_type" TEXT NOT NULL,
    "targeting_type" TEXT,
    "state" "AdCampaignStatus" NOT NULL DEFAULT 'enabled',
    "daily_budget_cents" INTEGER NOT NULL,
    "start_date" TIMESTAMP(3) NOT NULL,
    "end_date" TIMESTAMP(3),
    "marketplace_id" TEXT NOT NULL,
    "impressions_7d" INTEGER NOT NULL DEFAULT 0,
    "clicks_7d" INTEGER NOT NULL DEFAULT 0,
    "spend_cents_7d" INTEGER NOT NULL DEFAULT 0,
    "sales_cents_7d" INTEGER NOT NULL DEFAULT 0,
    "acos_7d" DOUBLE PRECISION,
    "ctr_7d" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "amazon_ad_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "amazon_reports" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "report_type" TEXT NOT NULL,
    "report_id" TEXT,
    "document_id" TEXT,
    "status" "ReportStatus" NOT NULL DEFAULT 'requested',
    "start_date" TIMESTAMP(3),
    "end_date" TIMESTAMP(3),
    "marketplace_id" TEXT NOT NULL,
    "download_url" TEXT,
    "error_message" TEXT,
    "row_count" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "amazon_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "source" TEXT NOT NULL,
    "uri" TEXT,
    "title" TEXT,
    "tags" TEXT[],
    "status" "IngestionJobStatus" NOT NULL DEFAULT 'queued',
    "result_doc_id" UUID,
    "progress_phase" TEXT,
    "progress_pct" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "bytes_processed" BIGINT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "ingestion_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_invocation_rationales" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID,
    "conversation_id" UUID NOT NULL,
    "message_id" TEXT,
    "tool_use_id" TEXT NOT NULL,
    "tool_name" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "tool_input_digest" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_invocation_rationales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_versions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "PromptStatus" NOT NULL DEFAULT 'archived',
    "body" TEXT NOT NULL,
    "description" TEXT,
    "canary_pct" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prompt_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_chunks" (
    "id" UUID NOT NULL,
    "doc_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "embedding" DOUBLE PRECISION[],
    "text_embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
    "relevant_hits" INTEGER NOT NULL DEFAULT 0,
    "total_retrievals" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memory_blacklist" (
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "reason" TEXT,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "last_hit_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memory_blacklist_pkey" PRIMARY KEY ("tenant_id","user_id","key")
);

-- CreateTable
CREATE TABLE "tool_chain_stats" (
    "prev_tool" TEXT NOT NULL,
    "next_tool" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_chain_stats_pkey" PRIMARY KEY ("prev_tool","next_tool")
);

-- CreateTable
CREATE TABLE "feature_flag_exposures" (
    "id" BIGSERIAL NOT NULL,
    "flag_id" UUID NOT NULL,
    "tenant_id" UUID,
    "user_id" UUID,
    "variant" TEXT NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feature_flag_exposures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_events" (
    "seq" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "amount_cents" INTEGER,
    "credits_delta" INTEGER,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "idempotency_key" TEXT,
    "actor_user_id" UUID,
    "source" TEXT NOT NULL DEFAULT 'system',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("seq")
);

-- CreateTable
CREATE TABLE "billing_balances" (
    "tenant_id" UUID NOT NULL,
    "credits_balance" INTEGER NOT NULL DEFAULT 0,
    "lifetime_cents" BIGINT NOT NULL DEFAULT 0,
    "last_seq" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_balances_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "billing_plans" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "stripe_price_id" TEXT,
    "stripe_product_id" TEXT,
    "monthly_cents" INTEGER NOT NULL,
    "yearly_cents" INTEGER,
    "monthly_credits" INTEGER NOT NULL DEFAULT 0,
    "limits" JSONB NOT NULL DEFAULT '{}',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stripe_customers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stripe_customer_id" TEXT NOT NULL,
    "email" TEXT,
    "default_payment_method" TEXT,
    "billing_details" JSONB,
    "delinquent" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stripe_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stripe_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "stripe_subscription_id" TEXT NOT NULL,
    "status" "StripeSubStatus" NOT NULL,
    "interval" TEXT NOT NULL DEFAULT 'monthly',
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "current_period_start" TIMESTAMP(3) NOT NULL,
    "current_period_end" TIMESTAMP(3) NOT NULL,
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "canceled_at" TIMESTAMP(3),
    "trial_end" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stripe_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stripe_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "stripe_invoice_id" TEXT NOT NULL,
    "number" TEXT,
    "status" "InvoiceStatus" NOT NULL,
    "amount_due_cents" INTEGER NOT NULL,
    "amount_paid_cents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "hosted_invoice_url" TEXT,
    "invoice_pdf" TEXT,
    "period_start" TIMESTAMP(3),
    "period_end" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stripe_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stripe_webhook_events" (
    "stripe_event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "payload" JSONB NOT NULL,
    "error" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "stripe_webhook_events_pkey" PRIMARY KEY ("stripe_event_id")
);

-- CreateTable
CREATE TABLE "email_contacts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "tags" TEXT[],
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "subscribed" BOOLEAN NOT NULL DEFAULT true,
    "unsubscribed_at" TIMESTAMP(3),
    "bounced" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_segments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "filter" JSONB NOT NULL DEFAULT '{}',
    "cached_count" INTEGER,
    "cached_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_text" TEXT,
    "defaults" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_campaigns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "template_id" UUID,
    "segment_id" UUID,
    "subject" TEXT NOT NULL,
    "from_name" TEXT,
    "from_email" TEXT,
    "status" "CampaignStatus" NOT NULL DEFAULT 'draft',
    "scheduled_at" TIMESTAMP(3),
    "total_recipients" INTEGER NOT NULL DEFAULT 0,
    "sent_count" INTEGER NOT NULL DEFAULT 0,
    "delivered_count" INTEGER NOT NULL DEFAULT 0,
    "open_count" INTEGER NOT NULL DEFAULT 0,
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "bounce_count" INTEGER NOT NULL DEFAULT 0,
    "unsubscribe_count" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_sends" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "to_email" TEXT NOT NULL,
    "status" "SendStatus" NOT NULL DEFAULT 'queued',
    "tracking_id" TEXT NOT NULL,
    "provider_message_id" TEXT,
    "error_message" TEXT,
    "sent_at" TIMESTAMP(3),
    "opened_at" TIMESTAMP(3),
    "clicked_at" TIMESTAMP(3),
    "open_count" INTEGER NOT NULL DEFAULT 0,
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_sends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "kind" "NotificationKind" NOT NULL DEFAULT 'info',
    "title" TEXT NOT NULL,
    "body" TEXT,
    "action_url" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "channels" JSONB NOT NULL DEFAULT '{}',
    "quiet_hours" JSONB,
    "email_digest" TEXT NOT NULL DEFAULT 'daily',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_products" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "sku" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "bullet_points" TEXT[],
    "price_cents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "brand" TEXT,
    "category" TEXT,
    "images" TEXT[],
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publish_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publish_targets" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" "PublishChannel" NOT NULL,
    "status" "PublishStatus" NOT NULL DEFAULT 'draft',
    "channel_payload" JSONB,
    "external_id" TEXT,
    "external_url" TEXT,
    "validation_errors" TEXT[],
    "publish_error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publish_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_dsar_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subject_email" TEXT NOT NULL,
    "subject_user_id" UUID,
    "type" "ComplianceDsarType" NOT NULL,
    "status" "ComplianceDsarStatus" NOT NULL DEFAULT 'received',
    "result_uri" TEXT,
    "affected_summary" JSONB,
    "reason" TEXT,
    "due_at" TIMESTAMP(3) NOT NULL,
    "requested_by" UUID,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_dsar_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "actor_email" TEXT,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT,
    "action" TEXT NOT NULL,
    "purpose" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_policies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "data_type" TEXT NOT NULL,
    "retention_days" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_run_at" TIMESTAMP(3),
    "last_deleted_count" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "retention_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "email" TEXT,
    "consent_type" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "version" TEXT NOT NULL,
    "ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "few_shot_pools" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "prompt_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "few_shot_pools_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "few_shot_examples" (
    "id" UUID NOT NULL,
    "pool_id" UUID NOT NULL,
    "input" TEXT NOT NULL,
    "output" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "embedding" JSONB,
    "quality" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "few_shot_examples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_optimization_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "prompt_key" TEXT,
    "base_prompt" TEXT NOT NULL,
    "winner_prompt" TEXT NOT NULL,
    "baseline_score" DOUBLE PRECISION NOT NULL,
    "winner_score" DOUBLE PRECISION NOT NULL,
    "improvement" DOUBLE PRECISION NOT NULL,
    "case_count" INTEGER NOT NULL,
    "report" JSONB NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prompt_optimization_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guardrail_policies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "guards" JSONB NOT NULL,
    "banned_phrases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "competitor_names" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guardrail_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guardrail_violations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "policy_id" UUID,
    "source" TEXT NOT NULL DEFAULT 'api',
    "action" TEXT NOT NULL,
    "risk_score" DOUBLE PRECISION NOT NULL,
    "blocked_by" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "violations" JSONB NOT NULL,
    "text_sample" TEXT,
    "user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guardrail_violations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "semantic_cache_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "namespace" TEXT NOT NULL,
    "query_hash" TEXT NOT NULL,
    "query_norm" TEXT NOT NULL,
    "response" TEXT NOT NULL,
    "embedding" JSONB NOT NULL,
    "model" TEXT,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_hit_at" TIMESTAMP(3),

    CONSTRAINT "semantic_cache_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_queue_queue_status_run_at_idx" ON "job_queue"("queue", "status", "run_at");

-- CreateIndex
CREATE INDEX "job_queue_status_run_at_idx" ON "job_queue"("status", "run_at");

-- CreateIndex
CREATE INDEX "webhook_subscriptions_tenant_id_idx" ON "webhook_subscriptions"("tenant_id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_subscription_id_attempted_at_idx" ON "webhook_deliveries"("subscription_id", "attempted_at" DESC);

-- CreateIndex
CREATE INDEX "feature_flags_key_idx" ON "feature_flags"("key");

-- CreateIndex
CREATE UNIQUE INDEX "feature_flags_tenant_id_key_key" ON "feature_flags"("tenant_id", "key");

-- CreateIndex
CREATE INDEX "experiment_results_flag_id_computed_for_idx" ON "experiment_results"("flag_id", "computed_for" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "experiment_results_flag_id_event_key_computed_for_key" ON "experiment_results"("flag_id", "event_key", "computed_for");

-- CreateIndex
CREATE INDEX "model_usage_tenant_id_created_at_idx" ON "model_usage"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "model_usage_created_at_idx" ON "model_usage"("created_at" DESC);

-- CreateIndex
CREATE INDEX "model_usage_model_created_at_idx" ON "model_usage"("model", "created_at" DESC);

-- CreateIndex
CREATE INDEX "model_usage_daily_day_idx" ON "model_usage_daily"("day" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "model_usage_daily_day_tenant_id_tier_key" ON "model_usage_daily"("day", "tenant_id", "tier");

-- CreateIndex
CREATE INDEX "alert_logs_created_at_idx" ON "alert_logs"("created_at" DESC);

-- CreateIndex
CREATE INDEX "alert_logs_severity_created_at_idx" ON "alert_logs"("severity", "created_at" DESC);

-- CreateIndex
CREATE INDEX "alert_logs_dedupe_key_created_at_idx" ON "alert_logs"("dedupe_key", "created_at" DESC);

-- CreateIndex
CREATE INDEX "alert_silences_expires_at_idx" ON "alert_silences"("expires_at");

-- CreateIndex
CREATE INDEX "tool_cache_expires_at_idx" ON "tool_cache"("expires_at");

-- CreateIndex
CREATE INDEX "tool_cache_tool_name_created_at_idx" ON "tool_cache"("tool_name", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "tool_cache_tenant_id_tool_name_input_hash_key" ON "tool_cache"("tenant_id", "tool_name", "input_hash");

-- CreateIndex
CREATE INDEX "tool_approval_requests_tenant_id_status_created_at_idx" ON "tool_approval_requests"("tenant_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "tool_approval_requests_conversation_id_status_idx" ON "tool_approval_requests"("conversation_id", "status");

-- CreateIndex
CREATE INDEX "plan_step_traces_tool_name_created_at_idx" ON "plan_step_traces"("tool_name", "created_at" DESC);

-- CreateIndex
CREATE INDEX "plan_step_traces_tenant_id_created_at_idx" ON "plan_step_traces"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "plan_step_traces_conversation_id_step_id_key" ON "plan_step_traces"("conversation_id", "step_id");

-- CreateIndex
CREATE INDEX "plan_step_daily_p95_tool_name_day_idx" ON "plan_step_daily_p95"("tool_name", "day" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "plan_step_daily_p95_day_tool_name_key" ON "plan_step_daily_p95"("day", "tool_name");

-- CreateIndex
CREATE INDEX "knowledge_docs_tenant_id_created_at_idx" ON "knowledge_docs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "knowledge_docs_tenant_id_tags_idx" ON "knowledge_docs"("tenant_id", "tags");

-- CreateIndex
CREATE INDEX "workflows_tenant_id_status_last_run_at_idx" ON "workflows"("tenant_id", "status", "last_run_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "workflow_versions_workflow_id_version_key" ON "workflow_versions"("workflow_id", "version");

-- CreateIndex
CREATE INDEX "workflow_triggers_enabled_next_fire_at_idx" ON "workflow_triggers"("enabled", "next_fire_at");

-- CreateIndex
CREATE INDEX "workflow_triggers_kind_enabled_idx" ON "workflow_triggers"("kind", "enabled");

-- CreateIndex
CREATE INDEX "workflow_runs_workflow_id_created_at_idx" ON "workflow_runs"("workflow_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "workflow_runs_tenant_id_status_created_at_idx" ON "workflow_runs"("tenant_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "workflow_step_runs_run_id_status_idx" ON "workflow_step_runs"("run_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_step_runs_run_id_node_id_attempt_key" ON "workflow_step_runs"("run_id", "node_id", "attempt");

-- CreateIndex
CREATE INDEX "amazon_accounts_tenant_id_idx" ON "amazon_accounts"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "amazon_accounts_tenant_id_seller_id_marketplace_id_key" ON "amazon_accounts"("tenant_id", "seller_id", "marketplace_id");

-- CreateIndex
CREATE INDEX "amazon_orders_account_id_purchase_date_idx" ON "amazon_orders"("account_id", "purchase_date" DESC);

-- CreateIndex
CREATE INDEX "amazon_orders_order_status_purchase_date_idx" ON "amazon_orders"("order_status", "purchase_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "amazon_orders_account_id_amazon_order_id_key" ON "amazon_orders"("account_id", "amazon_order_id");

-- CreateIndex
CREATE INDEX "amazon_order_items_order_id_idx" ON "amazon_order_items"("order_id");

-- CreateIndex
CREATE INDEX "amazon_order_items_asin_idx" ON "amazon_order_items"("asin");

-- CreateIndex
CREATE INDEX "amazon_order_items_sku_idx" ON "amazon_order_items"("sku");

-- CreateIndex
CREATE INDEX "amazon_inventory_items_account_id_last_updated_at_idx" ON "amazon_inventory_items"("account_id", "last_updated_at" DESC);

-- CreateIndex
CREATE INDEX "amazon_inventory_items_asin_idx" ON "amazon_inventory_items"("asin");

-- CreateIndex
CREATE UNIQUE INDEX "amazon_inventory_items_account_id_sku_marketplace_id_key" ON "amazon_inventory_items"("account_id", "sku", "marketplace_id");

-- CreateIndex
CREATE INDEX "amazon_ad_campaigns_account_id_state_idx" ON "amazon_ad_campaigns"("account_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "amazon_ad_campaigns_account_id_amazon_campaign_id_key" ON "amazon_ad_campaigns"("account_id", "amazon_campaign_id");

-- CreateIndex
CREATE INDEX "amazon_reports_account_id_created_at_idx" ON "amazon_reports"("account_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "amazon_reports_status_idx" ON "amazon_reports"("status");

-- CreateIndex
CREATE INDEX "ingestion_jobs_tenant_id_created_at_idx" ON "ingestion_jobs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ingestion_jobs_status_created_at_idx" ON "ingestion_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "tool_invocation_rationales_tenant_id_created_at_idx" ON "tool_invocation_rationales"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "tool_invocation_rationales_tool_name_created_at_idx" ON "tool_invocation_rationales"("tool_name", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "tool_invocation_rationales_conversation_id_tool_use_id_key" ON "tool_invocation_rationales"("conversation_id", "tool_use_id");

-- CreateIndex
CREATE INDEX "prompt_versions_key_status_idx" ON "prompt_versions"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "prompt_versions_key_version_key" ON "prompt_versions"("key", "version");

-- CreateIndex
CREATE INDEX "knowledge_chunks_tenant_id_idx" ON "knowledge_chunks"("tenant_id");

-- CreateIndex
CREATE INDEX "knowledge_chunks_doc_id_ordinal_idx" ON "knowledge_chunks"("doc_id", "ordinal");

-- CreateIndex
CREATE INDEX "memory_blacklist_tenant_id_user_id_idx" ON "memory_blacklist"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "memory_blacklist_hit_count_idx" ON "memory_blacklist"("hit_count" DESC);

-- CreateIndex
CREATE INDEX "tool_chain_stats_prev_tool_count_idx" ON "tool_chain_stats"("prev_tool", "count" DESC);

-- CreateIndex
CREATE INDEX "feature_flag_exposures_flag_id_created_at_idx" ON "feature_flag_exposures"("flag_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "feature_flag_exposures_flag_id_variant_idx" ON "feature_flag_exposures"("flag_id", "variant");

-- CreateIndex
CREATE INDEX "billing_events_tenant_id_seq_idx" ON "billing_events"("tenant_id", "seq");

-- CreateIndex
CREATE INDEX "billing_events_tenant_id_type_created_at_idx" ON "billing_events"("tenant_id", "type", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "billing_events_tenant_id_idempotency_key_key" ON "billing_events"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "billing_plans_code_key" ON "billing_plans"("code");

-- CreateIndex
CREATE INDEX "billing_plans_active_sort_order_idx" ON "billing_plans"("active", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_customers_tenant_id_key" ON "stripe_customers"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_customers_stripe_customer_id_key" ON "stripe_customers"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_subscriptions_stripe_subscription_id_key" ON "stripe_subscriptions"("stripe_subscription_id");

-- CreateIndex
CREATE INDEX "stripe_subscriptions_tenant_id_status_idx" ON "stripe_subscriptions"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stripe_invoices_stripe_invoice_id_key" ON "stripe_invoices"("stripe_invoice_id");

-- CreateIndex
CREATE INDEX "stripe_invoices_tenant_id_created_at_idx" ON "stripe_invoices"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "stripe_invoices_status_idx" ON "stripe_invoices"("status");

-- CreateIndex
CREATE INDEX "stripe_webhook_events_type_received_at_idx" ON "stripe_webhook_events"("type", "received_at" DESC);

-- CreateIndex
CREATE INDEX "stripe_webhook_events_processed_idx" ON "stripe_webhook_events"("processed");

-- CreateIndex
CREATE INDEX "email_contacts_tenant_id_subscribed_idx" ON "email_contacts"("tenant_id", "subscribed");

-- CreateIndex
CREATE INDEX "email_contacts_tenant_id_tags_idx" ON "email_contacts"("tenant_id", "tags");

-- CreateIndex
CREATE UNIQUE INDEX "email_contacts_tenant_id_email_key" ON "email_contacts"("tenant_id", "email");

-- CreateIndex
CREATE INDEX "email_segments_tenant_id_idx" ON "email_segments"("tenant_id");

-- CreateIndex
CREATE INDEX "email_templates_tenant_id_idx" ON "email_templates"("tenant_id");

-- CreateIndex
CREATE INDEX "email_campaigns_tenant_id_status_scheduled_at_idx" ON "email_campaigns"("tenant_id", "status", "scheduled_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_sends_tracking_id_key" ON "email_sends"("tracking_id");

-- CreateIndex
CREATE INDEX "email_sends_campaign_id_status_idx" ON "email_sends"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "email_sends_tenant_id_created_at_idx" ON "email_sends"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_tenant_id_user_id_read_created_at_idx" ON "notifications"("tenant_id", "user_id", "read", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_tenant_id_user_id_key" ON "notification_preferences"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "publish_products_tenant_id_created_at_idx" ON "publish_products"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "publish_products_tenant_id_sku_key" ON "publish_products"("tenant_id", "sku");

-- CreateIndex
CREATE INDEX "publish_targets_tenant_id_status_idx" ON "publish_targets"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "publish_targets_status_channel_idx" ON "publish_targets"("status", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "publish_targets_product_id_channel_key" ON "publish_targets"("product_id", "channel");

-- CreateIndex
CREATE INDEX "compliance_dsar_requests_tenant_id_status_created_at_idx" ON "compliance_dsar_requests"("tenant_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "compliance_dsar_requests_status_due_at_idx" ON "compliance_dsar_requests"("status", "due_at");

-- CreateIndex
CREATE INDEX "access_audit_logs_tenant_id_created_at_idx" ON "access_audit_logs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "access_audit_logs_resource_type_resource_id_idx" ON "access_audit_logs"("resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "access_audit_logs_actor_user_id_created_at_idx" ON "access_audit_logs"("actor_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "retention_policies_enabled_idx" ON "retention_policies"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "retention_policies_tenant_id_data_type_key" ON "retention_policies"("tenant_id", "data_type");

-- CreateIndex
CREATE INDEX "consent_records_tenant_id_consent_type_created_at_idx" ON "consent_records"("tenant_id", "consent_type", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "few_shot_pools_tenant_id_name_key" ON "few_shot_pools"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "few_shot_examples_pool_id_idx" ON "few_shot_examples"("pool_id");

-- CreateIndex
CREATE INDEX "prompt_optimization_runs_tenant_id_created_at_idx" ON "prompt_optimization_runs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "prompt_optimization_runs_prompt_key_idx" ON "prompt_optimization_runs"("prompt_key");

-- CreateIndex
CREATE INDEX "guardrail_policies_tenant_id_is_default_idx" ON "guardrail_policies"("tenant_id", "is_default");

-- CreateIndex
CREATE UNIQUE INDEX "guardrail_policies_tenant_id_name_key" ON "guardrail_policies"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "guardrail_violations_tenant_id_created_at_idx" ON "guardrail_violations"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "guardrail_violations_tenant_id_action_idx" ON "guardrail_violations"("tenant_id", "action");

-- CreateIndex
CREATE INDEX "semantic_cache_entries_namespace_idx" ON "semantic_cache_entries"("namespace");

-- CreateIndex
CREATE INDEX "semantic_cache_entries_expires_at_idx" ON "semantic_cache_entries"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_cache_entries_namespace_query_hash_key" ON "semantic_cache_entries"("namespace", "query_hash");

-- CreateIndex
CREATE INDEX "conversations_parent_conversation_id_idx" ON "conversations"("parent_conversation_id");

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "webhook_subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiment_results" ADD CONSTRAINT "experiment_results_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_versions" ADD CONSTRAINT "workflow_versions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_triggers" ADD CONSTRAINT "workflow_triggers_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_step_runs" ADD CONSTRAINT "workflow_step_runs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "amazon_orders" ADD CONSTRAINT "amazon_orders_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "amazon_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "amazon_order_items" ADD CONSTRAINT "amazon_order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "amazon_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "amazon_inventory_items" ADD CONSTRAINT "amazon_inventory_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "amazon_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "amazon_ad_campaigns" ADD CONSTRAINT "amazon_ad_campaigns_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "amazon_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "amazon_reports" ADD CONSTRAINT "amazon_reports_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "amazon_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_doc_id_fkey" FOREIGN KEY ("doc_id") REFERENCES "knowledge_docs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flag_exposures" ADD CONSTRAINT "feature_flag_exposures_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stripe_subscriptions" ADD CONSTRAINT "stripe_subscriptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "stripe_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stripe_subscriptions" ADD CONSTRAINT "stripe_subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "billing_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stripe_invoices" ADD CONSTRAINT "stripe_invoices_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "stripe_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_campaigns" ADD CONSTRAINT "email_campaigns_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "email_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sends" ADD CONSTRAINT "email_sends_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "email_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sends" ADD CONSTRAINT "email_sends_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "email_contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publish_targets" ADD CONSTRAINT "publish_targets_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "publish_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "few_shot_examples" ADD CONSTRAINT "few_shot_examples_pool_id_fkey" FOREIGN KEY ("pool_id") REFERENCES "few_shot_pools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guardrail_violations" ADD CONSTRAINT "guardrail_violations_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "guardrail_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
