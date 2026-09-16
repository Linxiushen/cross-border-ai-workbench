-- CreateEnum
CREATE TYPE "PpcObjective" AS ENUM ('acos', 'tos', 'sales');

-- CreateEnum
CREATE TYPE "PpcGoalStatus" AS ENUM ('active', 'paused', 'archived');

-- CreateEnum
CREATE TYPE "PpcDecisionAction" AS ENUM ('bidUp', 'bidDown', 'pauseKeyword', 'addNegative', 'dayparting');

-- CreateEnum
CREATE TYPE "PpcDecisionRiskTier" AS ENUM ('low', 'med', 'high');

-- CreateEnum
CREATE TYPE "PpcDecisionStatus" AS ENUM ('pending', 'approved', 'applied', 'rejected');

-- CreateEnum
CREATE TYPE "OpportunityScanStatus" AS ENUM ('queued', 'running', 'done', 'failed');

-- DropForeignKey
ALTER TABLE "workflow_alert_firings" DROP CONSTRAINT "workflow_alert_firings_rule_id_fkey";

-- AlterTable
ALTER TABLE "tenant_themes" ADD COLUMN     "accent_color" TEXT,
ADD COLUMN     "email_from_name" TEXT,
ADD COLUMN     "favicon_url" TEXT;

-- AlterTable
ALTER TABLE "workflow_alert_firings" ALTER COLUMN "fired_at" SET DATA TYPE TIMESTAMP(3);

-- AlterTable
ALTER TABLE "workflow_alert_rules" ALTER COLUMN "last_eval_at" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "last_fired_at" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMP(3),
ALTER COLUMN "updated_at" DROP DEFAULT,
ALTER COLUMN "updated_at" SET DATA TYPE TIMESTAMP(3);

-- CreateTable
CREATE TABLE "sso_config_rows" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email_domain" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "issuer_url" TEXT,
    "metadata_xml" TEXT,
    "client_id" TEXT,
    "client_secret" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "jit_provisioning" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sso_config_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_arena_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "task" TEXT NOT NULL,
    "models" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "benchmark_arena_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_arena_results" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "output" TEXT NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "cost_usd" DOUBLE PRECISION NOT NULL,
    "tokens_in" INTEGER NOT NULL,
    "tokens_out" INTEGER NOT NULL,
    "error_message" TEXT,
    "finished_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_arena_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "keyword_terms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "term" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL,
    "search_volume" INTEGER,
    "cpc_cents" INTEGER,
    "competition" DOUBLE PRECISION,
    "intent" TEXT,
    "cluster_id" UUID,
    "embedding" BYTEA,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "keyword_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "keyword_clusters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "narrative" TEXT,
    "term_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "keyword_clusters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "keyword_trackers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL,
    "keyword_term_ids" JSONB NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'daily',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "keyword_trackers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "keyword_rank_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tracker_id" UUID NOT NULL,
    "keyword_term_id" UUID NOT NULL,
    "rank" INTEGER,
    "page" INTEGER,
    "is_organic" BOOLEAN NOT NULL DEFAULT true,
    "is_sponsored" BOOLEAN NOT NULL DEFAULT false,
    "taken_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "keyword_rank_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "reviewer_id" TEXT,
    "verified_purchase" BOOLEAN NOT NULL DEFAULT false,
    "helpful_votes" INTEGER,
    "posted_at" TIMESTAMP(3) NOT NULL,
    "sentiment" TEXT,
    "emotion" TEXT,
    "embedding" BYTEA,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_themes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "support_count" INTEGER NOT NULL DEFAULT 0,
    "exemplar_review_ids" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_themes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_theme_reports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL,
    "theme_ids" JSONB NOT NULL,
    "overall_sentiment" TEXT NOT NULL,
    "narrative" TEXT NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_theme_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ppc_goals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "objective" "PpcObjective" NOT NULL,
    "target" DOUBLE PRECISION NOT NULL,
    "guardrails" JSONB NOT NULL DEFAULT '{}',
    "status" "PpcGoalStatus" NOT NULL DEFAULT 'active',
    "last_run_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ppc_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ppc_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "goal_id" UUID NOT NULL,
    "action" "PpcDecisionAction" NOT NULL,
    "target_entity_type" TEXT NOT NULL,
    "target_entity_id" TEXT NOT NULL,
    "delta_json" JSONB NOT NULL DEFAULT '{}',
    "predicted_impact" JSONB NOT NULL DEFAULT '{}',
    "rationale" TEXT NOT NULL,
    "riskTier" "PpcDecisionRiskTier" NOT NULL,
    "status" "PpcDecisionStatus" NOT NULL DEFAULT 'pending',
    "applied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ppc_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_scans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "seed_query" TEXT,
    "category" TEXT,
    "marketplace" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "status" "OpportunityScanStatus" NOT NULL DEFAULT 'queued',
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "asin_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scan_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "bsr" INTEGER,
    "price_cents" INTEGER,
    "review_count" INTEGER,
    "rating" DOUBLE PRECISION,
    "estimated_revenue_cents" INTEGER,
    "taken_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "asin_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_niches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scan_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "asin_ids" JSONB NOT NULL,
    "score_overall" DOUBLE PRECISION NOT NULL,
    "score_demand" DOUBLE PRECISION NOT NULL,
    "score_competition" DOUBLE PRECISION NOT NULL,
    "score_seasonality" DOUBLE PRECISION NOT NULL,
    "score_barrier" DOUBLE PRECISION NOT NULL,
    "rationale" TEXT NOT NULL,
    "score_breakdown" JSONB,
    "confidence" DOUBLE PRECISION,
    "reasoning" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_niches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_briefs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "niche_id" UUID NOT NULL,
    "avatar" JSONB NOT NULL,
    "pain_points" JSONB NOT NULL,
    "competitor_weaknesses" JSONB NOT NULL,
    "recommended_usps" JSONB NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_briefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_watchlist_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "niche_id" UUID NOT NULL,
    "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "snooze_until" TIMESTAMP(3),
    "last_notified_at" TIMESTAMP(3),
    "alerts_enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "opportunity_watchlist_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "niche_score_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "niche_id" UUID NOT NULL,
    "demand" DOUBLE PRECISION NOT NULL,
    "competition" DOUBLE PRECISION NOT NULL,
    "margin" DOUBLE PRECISION NOT NULL,
    "trend" DOUBLE PRECISION NOT NULL,
    "seasonality" DOUBLE PRECISION NOT NULL,
    "total" DOUBLE PRECISION NOT NULL,
    "snapped_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "niche_score_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "niche_compare_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "niche_ids" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "niche_compare_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_cost_profiles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "unit_cogs_cents" INTEGER NOT NULL,
    "inbound_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "packaging_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "other_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sku_cost_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_profit_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "units_sold" INTEGER NOT NULL DEFAULT 0,
    "revenue_cents" INTEGER NOT NULL DEFAULT 0,
    "cogs_cents" INTEGER NOT NULL DEFAULT 0,
    "amazon_fees_cents" INTEGER NOT NULL DEFAULT 0,
    "ad_spend_cents" INTEGER NOT NULL DEFAULT 0,
    "refunds_cents" INTEGER NOT NULL DEFAULT 0,
    "net_profit_cents" INTEGER NOT NULL DEFAULT 0,
    "margin_pct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "acos_pct" DOUBLE PRECISION,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sku_profit_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profit_anomalies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "dimension" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "z_score" DOUBLE PRECISION NOT NULL,
    "narrative" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profit_anomalies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_drafts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "asin" TEXT,
    "marketplace" TEXT NOT NULL,
    "seed_keywords" JSONB NOT NULL,
    "product_features" JSONB NOT NULL,
    "brand" TEXT,
    "category" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "listing_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "listing_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_audit_reports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "listing_version_id" UUID NOT NULL,
    "cosmo_score" INTEGER NOT NULL,
    "section_scores" JSONB NOT NULL,
    "missing_keywords" TEXT[],
    "recommendations" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_audit_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_run_traces" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "message_id" UUID,
    "model" TEXT,
    "total_tokens_in" INTEGER,
    "total_tokens_out" INTEGER,
    "total_cost_usd" DOUBLE PRECISION,
    "duration_ms" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "error_reason" TEXT,

    CONSTRAINT "agent_run_traces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_call_spans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_trace_id" UUID NOT NULL,
    "tool_name" TEXT NOT NULL,
    "input_json" JSONB,
    "output_json" JSONB,
    "duration_ms" INTEGER,
    "cost_usd" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "error_message" TEXT,
    "parent_span_id" UUID,

    CONSTRAINT "tool_call_spans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "response_body_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_quota_policy" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "window_seconds" INTEGER NOT NULL,
    "max_calls" INTEGER NOT NULL,
    "current_window" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_quota_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quota_violation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "denied_at" TIMESTAMP(3) NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "quota_violation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_mcp_tool" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'POST',
    "auth_header" TEXT,
    "input_schema" JSONB NOT NULL,
    "output_schema" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_mcp_tool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_mcp_tool_call" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tool_id" UUID NOT NULL,
    "input_json" JSONB NOT NULL,
    "output_json" JSONB,
    "status_code" INTEGER,
    "duration_ms" INTEGER NOT NULL,
    "error_message" TEXT,
    "called_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_mcp_tool_call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "personal_access_tokens" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "hashed_token" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "last_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "personal_access_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_server_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "token_id" UUID NOT NULL,
    "client_name" TEXT,
    "ip" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "call_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "mcp_server_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_library_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "active_version_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prompt_library_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_library_versions" (
    "id" UUID NOT NULL,
    "prompt_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "metadata" JSONB,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prompt_library_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_ab_tests" (
    "id" UUID NOT NULL,
    "prompt_id" UUID NOT NULL,
    "variant_a" TEXT NOT NULL,
    "variant_b" TEXT NOT NULL,
    "sample_size" INTEGER NOT NULL,
    "results" JSONB,
    "status" TEXT NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "prompt_ab_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_catalog_entries" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_usd_cents" INTEGER NOT NULL,
    "billing_cycle" TEXT NOT NULL DEFAULT 'monthly',
    "credits_included" INTEGER NOT NULL DEFAULT 0,
    "features" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "plan_catalog_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cancellation_reasons" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "feedback" TEXT,
    "canceled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cancellation_reasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_listings" (
    "id" UUID NOT NULL,
    "listing_type" TEXT NOT NULL,
    "src_tenant_id" UUID NOT NULL,
    "src_resource_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "tags" JSONB NOT NULL DEFAULT '[]',
    "icon" TEXT,
    "author_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "installs" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "marketplace_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketplace_installs" (
    "id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "installed_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "marketplace_installs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_states" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "current_step" INTEGER NOT NULL DEFAULT 1,
    "completed_steps" JSONB NOT NULL DEFAULT '[]',
    "brand_filled" BOOLEAN NOT NULL DEFAULT false,
    "integration_connected" BOOLEAN NOT NULL DEFAULT false,
    "team_invited" BOOLEAN NOT NULL DEFAULT false,
    "first_agent_call" BOOLEAN NOT NULL DEFAULT false,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "onboarding_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resource_presence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "user_email" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "resource_presence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_integrations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "workspace_name" TEXT,
    "signing_secret" TEXT NOT NULL,
    "bot_token" TEXT,
    "default_agent_runtime" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "last_event_at" TIMESTAMP(3),

    CONSTRAINT "chat_integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_message_events" (
    "id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "external_message_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "user_text" TEXT NOT NULL,
    "agent_reply" TEXT,
    "status" TEXT NOT NULL,
    "latency_ms" INTEGER,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_message_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "status_incidents" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "postmortem_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "status_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "a2a_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "external_agent_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_message_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "a2a_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "a2a_messages" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'done',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "a2a_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_policies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "threshold" JSONB,
    "require_approval" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMP(3),
    "reason" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_llm_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "api_key" TEXT NOT NULL,
    "base_url_override" TEXT,
    "model_override" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "added_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "last_tested_at" TIMESTAMP(3),
    "test_status" TEXT,

    CONSTRAINT "tenant_llm_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_budgets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period_kind" TEXT NOT NULL DEFAULT 'month',
    "monthly_limit_usd" DOUBLE PRECISION NOT NULL,
    "alert_thresholds" JSONB NOT NULL,
    "notify_emails" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "budget_alerts_fired" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "budget_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "period" TEXT NOT NULL,
    "fired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "budget_alerts_fired_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sso_config_rows_email_domain_key" ON "sso_config_rows"("email_domain");

-- CreateIndex
CREATE INDEX "benchmark_arena_runs_tenant_id_created_at_idx" ON "benchmark_arena_runs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "benchmark_arena_results_run_id_idx" ON "benchmark_arena_results"("run_id");

-- CreateIndex
CREATE INDEX "keyword_terms_tenant_id_marketplace_idx" ON "keyword_terms"("tenant_id", "marketplace");

-- CreateIndex
CREATE INDEX "keyword_terms_tenant_id_cluster_id_idx" ON "keyword_terms"("tenant_id", "cluster_id");

-- CreateIndex
CREATE UNIQUE INDEX "keyword_terms_tenant_id_term_marketplace_key" ON "keyword_terms"("tenant_id", "term", "marketplace");

-- CreateIndex
CREATE INDEX "keyword_clusters_tenant_id_idx" ON "keyword_clusters"("tenant_id");

-- CreateIndex
CREATE INDEX "keyword_trackers_tenant_id_asin_idx" ON "keyword_trackers"("tenant_id", "asin");

-- CreateIndex
CREATE INDEX "keyword_rank_snapshots_tenant_id_tracker_id_taken_at_idx" ON "keyword_rank_snapshots"("tenant_id", "tracker_id", "taken_at");

-- CreateIndex
CREATE INDEX "keyword_rank_snapshots_keyword_term_id_taken_at_idx" ON "keyword_rank_snapshots"("keyword_term_id", "taken_at");

-- CreateIndex
CREATE INDEX "reviews_tenant_id_asin_posted_at_idx" ON "reviews"("tenant_id", "asin", "posted_at" DESC);

-- CreateIndex
CREATE INDEX "reviews_tenant_id_asin_sentiment_idx" ON "reviews"("tenant_id", "asin", "sentiment");

-- CreateIndex
CREATE INDEX "review_themes_tenant_id_asin_kind_idx" ON "review_themes"("tenant_id", "asin", "kind");

-- CreateIndex
CREATE INDEX "review_theme_reports_tenant_id_asin_generated_at_idx" ON "review_theme_reports"("tenant_id", "asin", "generated_at" DESC);

-- CreateIndex
CREATE INDEX "ppc_goals_tenant_id_status_idx" ON "ppc_goals"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "ppc_goals_campaign_id_idx" ON "ppc_goals"("campaign_id");

-- CreateIndex
CREATE INDEX "ppc_decisions_tenant_id_status_created_at_idx" ON "ppc_decisions"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "ppc_decisions_goal_id_created_at_idx" ON "ppc_decisions"("goal_id", "created_at");

-- CreateIndex
CREATE INDEX "opportunity_scans_tenant_id_created_at_idx" ON "opportunity_scans"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "opportunity_scans_tenant_id_status_idx" ON "opportunity_scans"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "asin_snapshots_tenant_id_asin_idx" ON "asin_snapshots"("tenant_id", "asin");

-- CreateIndex
CREATE INDEX "asin_snapshots_scan_id_idx" ON "asin_snapshots"("scan_id");

-- CreateIndex
CREATE INDEX "opportunity_niches_tenant_id_score_overall_idx" ON "opportunity_niches"("tenant_id", "score_overall" DESC);

-- CreateIndex
CREATE INDEX "opportunity_niches_scan_id_idx" ON "opportunity_niches"("scan_id");

-- CreateIndex
CREATE INDEX "opportunity_briefs_tenant_id_niche_id_idx" ON "opportunity_briefs"("tenant_id", "niche_id");

-- CreateIndex
CREATE INDEX "opportunity_watchlist_items_tenant_id_added_at_idx" ON "opportunity_watchlist_items"("tenant_id", "added_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "opportunity_watchlist_items_tenant_id_niche_id_key" ON "opportunity_watchlist_items"("tenant_id", "niche_id");

-- CreateIndex
CREATE INDEX "niche_score_snapshots_niche_id_snapped_at_idx" ON "niche_score_snapshots"("niche_id", "snapped_at" DESC);

-- CreateIndex
CREATE INDEX "niche_score_snapshots_tenant_id_snapped_at_idx" ON "niche_score_snapshots"("tenant_id", "snapped_at" DESC);

-- CreateIndex
CREATE INDEX "niche_compare_sessions_tenant_id_created_at_idx" ON "niche_compare_sessions"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "sku_cost_profiles_tenant_id_sku_idx" ON "sku_cost_profiles"("tenant_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "sku_cost_profiles_tenant_id_sku_effective_from_key" ON "sku_cost_profiles"("tenant_id", "sku", "effective_from");

-- CreateIndex
CREATE INDEX "sku_profit_snapshots_tenant_id_period_period_start_idx" ON "sku_profit_snapshots"("tenant_id", "period", "period_start" DESC);

-- CreateIndex
CREATE INDEX "sku_profit_snapshots_tenant_id_sku_period_period_start_idx" ON "sku_profit_snapshots"("tenant_id", "sku", "period", "period_start" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "sku_profit_snapshots_tenant_id_sku_period_period_start_key" ON "sku_profit_snapshots"("tenant_id", "sku", "period", "period_start");

-- CreateIndex
CREATE INDEX "profit_anomalies_tenant_id_severity_detected_at_idx" ON "profit_anomalies"("tenant_id", "severity", "detected_at" DESC);

-- CreateIndex
CREATE INDEX "profit_anomalies_tenant_id_sku_detected_at_idx" ON "profit_anomalies"("tenant_id", "sku", "detected_at" DESC);

-- CreateIndex
CREATE INDEX "profit_anomalies_snapshot_id_idx" ON "profit_anomalies"("snapshot_id");

-- CreateIndex
CREATE INDEX "listing_drafts_tenant_id_created_at_idx" ON "listing_drafts"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "listing_drafts_tenant_id_status_idx" ON "listing_drafts"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "listing_drafts_tenant_id_asin_idx" ON "listing_drafts"("tenant_id", "asin");

-- CreateIndex
CREATE INDEX "listing_audit_reports_tenant_id_created_at_idx" ON "listing_audit_reports"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "listing_audit_reports_listing_version_id_idx" ON "listing_audit_reports"("listing_version_id");

-- CreateIndex
CREATE INDEX "agent_run_traces_tenant_id_started_at_idx" ON "agent_run_traces"("tenant_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "agent_run_traces_tenant_id_conversation_id_started_at_idx" ON "agent_run_traces"("tenant_id", "conversation_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "agent_run_traces_tenant_id_status_idx" ON "agent_run_traces"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "tool_call_spans_run_trace_id_started_at_idx" ON "tool_call_spans"("run_trace_id", "started_at");

-- CreateIndex
CREATE INDEX "tool_call_spans_tenant_id_tool_name_started_at_idx" ON "tool_call_spans"("tenant_id", "tool_name", "started_at" DESC);

-- CreateIndex
CREATE INDEX "tool_call_spans_parent_span_id_idx" ON "tool_call_spans"("parent_span_id");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE INDEX "idempotency_keys_tenant_id_created_at_idx" ON "idempotency_keys"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_endpoint_idempotency_key_key" ON "idempotency_keys"("tenant_id", "endpoint", "idempotency_key");

-- CreateIndex
CREATE INDEX "tool_quota_policy_target_idx" ON "tool_quota_policy"("target");

-- CreateIndex
CREATE UNIQUE INDEX "tool_quota_policy_tenant_id_target_key" ON "tool_quota_policy"("tenant_id", "target");

-- CreateIndex
CREATE INDEX "quota_violation_tenant_id_denied_at_idx" ON "quota_violation"("tenant_id", "denied_at" DESC);

-- CreateIndex
CREATE INDEX "quota_violation_target_denied_at_idx" ON "quota_violation"("target", "denied_at" DESC);

-- CreateIndex
CREATE INDEX "custom_mcp_tool_tenant_id_enabled_idx" ON "custom_mcp_tool"("tenant_id", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "custom_mcp_tool_tenant_id_name_key" ON "custom_mcp_tool"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "custom_mcp_tool_call_tool_id_called_at_idx" ON "custom_mcp_tool_call"("tool_id", "called_at" DESC);

-- CreateIndex
CREATE INDEX "custom_mcp_tool_call_tenant_id_called_at_idx" ON "custom_mcp_tool_call"("tenant_id", "called_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "personal_access_tokens_hashed_token_key" ON "personal_access_tokens"("hashed_token");

-- CreateIndex
CREATE INDEX "personal_access_tokens_tenant_id_user_id_idx" ON "personal_access_tokens"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "personal_access_tokens_prefix_idx" ON "personal_access_tokens"("prefix");

-- CreateIndex
CREATE INDEX "mcp_server_sessions_tenant_id_started_at_idx" ON "mcp_server_sessions"("tenant_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "mcp_server_sessions_token_id_idx" ON "mcp_server_sessions"("token_id");

-- CreateIndex
CREATE INDEX "prompt_library_entries_tenant_id_updated_at_idx" ON "prompt_library_entries"("tenant_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "prompt_library_entries_tenant_id_category_idx" ON "prompt_library_entries"("tenant_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "prompt_library_entries_tenant_id_name_key" ON "prompt_library_entries"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "prompt_library_versions_prompt_id_created_at_idx" ON "prompt_library_versions"("prompt_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "prompt_library_versions_prompt_id_version_key" ON "prompt_library_versions"("prompt_id", "version");

-- CreateIndex
CREATE INDEX "prompt_ab_tests_prompt_id_started_at_idx" ON "prompt_ab_tests"("prompt_id", "started_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "plan_catalog_entries_code_key" ON "plan_catalog_entries"("code");

-- CreateIndex
CREATE INDEX "plan_catalog_entries_active_sort_order_idx" ON "plan_catalog_entries"("active", "sort_order");

-- CreateIndex
CREATE INDEX "cancellation_reasons_tenant_id_canceled_at_idx" ON "cancellation_reasons"("tenant_id", "canceled_at" DESC);

-- CreateIndex
CREATE INDEX "cancellation_reasons_reason_idx" ON "cancellation_reasons"("reason");

-- CreateIndex
CREATE INDEX "marketplace_listings_listing_type_status_installs_idx" ON "marketplace_listings"("listing_type", "status", "installs" DESC);

-- CreateIndex
CREATE INDEX "marketplace_listings_src_tenant_id_status_idx" ON "marketplace_listings"("src_tenant_id", "status");

-- CreateIndex
CREATE INDEX "marketplace_installs_tenant_id_created_at_idx" ON "marketplace_installs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "marketplace_installs_listing_id_tenant_id_key" ON "marketplace_installs"("listing_id", "tenant_id");

-- CreateIndex
CREATE INDEX "onboarding_states_tenant_id_idx" ON "onboarding_states"("tenant_id");

-- CreateIndex
CREATE INDEX "resource_presence_resource_type_resource_id_idx" ON "resource_presence"("resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "resource_presence_tenant_id_resource_type_resource_id_idx" ON "resource_presence"("tenant_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "resource_presence_last_heartbeat_at_idx" ON "resource_presence"("last_heartbeat_at");

-- CreateIndex
CREATE UNIQUE INDEX "resource_presence_session_id_key" ON "resource_presence"("session_id");

-- CreateIndex
CREATE INDEX "chat_integrations_tenant_id_idx" ON "chat_integrations"("tenant_id");

-- CreateIndex
CREATE INDEX "chat_integrations_platform_workspace_name_idx" ON "chat_integrations"("platform", "workspace_name");

-- CreateIndex
CREATE INDEX "chat_message_events_integration_id_created_at_idx" ON "chat_message_events"("integration_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "chat_message_events_status_idx" ON "chat_message_events"("status");

-- CreateIndex
CREATE INDEX "status_incidents_started_at_idx" ON "status_incidents"("started_at" DESC);

-- CreateIndex
CREATE INDEX "a2a_sessions_tenant_id_started_at_idx" ON "a2a_sessions"("tenant_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "a2a_messages_session_id_created_at_idx" ON "a2a_messages"("session_id", "created_at");

-- CreateIndex
CREATE INDEX "approval_policies_tenant_id_enabled_idx" ON "approval_policies"("tenant_id", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "approval_policies_tenant_id_target_key" ON "approval_policies"("tenant_id", "target");

-- CreateIndex
CREATE INDEX "approval_requests_tenant_id_status_requested_at_idx" ON "approval_requests"("tenant_id", "status", "requested_at" DESC);

-- CreateIndex
CREATE INDEX "approval_requests_tenant_id_target_status_idx" ON "approval_requests"("tenant_id", "target", "status");

-- CreateIndex
CREATE INDEX "approval_requests_status_expires_at_idx" ON "approval_requests"("status", "expires_at");

-- CreateIndex
CREATE INDEX "tenant_llm_keys_tenant_id_idx" ON "tenant_llm_keys"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_llm_keys_tenant_id_provider_key" ON "tenant_llm_keys"("tenant_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_budgets_tenant_id_period_kind_key" ON "tenant_budgets"("tenant_id", "period_kind");

-- CreateIndex
CREATE INDEX "budget_alerts_fired_tenant_id_fired_at_idx" ON "budget_alerts_fired"("tenant_id", "fired_at" DESC);

-- CreateIndex
CREATE INDEX "budget_alerts_fired_tenant_id_budget_id_period_level_idx" ON "budget_alerts_fired"("tenant_id", "budget_id", "period", "level");

-- CreateIndex
CREATE INDEX "dsar_requests_user_id_created_at_idx" ON "dsar_requests"("user_id", "created_at" DESC);

-- RenameForeignKey
ALTER TABLE "workflow_dead_letters" RENAME CONSTRAINT "workflow_dead_letters_run_fkey" TO "workflow_dead_letters_run_id_fkey";

-- RenameForeignKey
ALTER TABLE "workflow_dead_letters" RENAME CONSTRAINT "workflow_dead_letters_workflow_fkey" TO "workflow_dead_letters_workflow_id_fkey";

-- AddForeignKey
ALTER TABLE "benchmark_arena_results" ADD CONSTRAINT "benchmark_arena_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "benchmark_arena_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workflow_alert_firings" ADD CONSTRAINT "workflow_alert_firings_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "workflow_alert_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_terms" ADD CONSTRAINT "keyword_terms_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_terms" ADD CONSTRAINT "keyword_terms_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "keyword_clusters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_clusters" ADD CONSTRAINT "keyword_clusters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_trackers" ADD CONSTRAINT "keyword_trackers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_rank_snapshots" ADD CONSTRAINT "keyword_rank_snapshots_tracker_id_fkey" FOREIGN KEY ("tracker_id") REFERENCES "keyword_trackers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "keyword_rank_snapshots" ADD CONSTRAINT "keyword_rank_snapshots_keyword_term_id_fkey" FOREIGN KEY ("keyword_term_id") REFERENCES "keyword_terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_themes" ADD CONSTRAINT "review_themes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_theme_reports" ADD CONSTRAINT "review_theme_reports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ppc_goals" ADD CONSTRAINT "ppc_goals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ppc_decisions" ADD CONSTRAINT "ppc_decisions_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "ppc_goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ppc_decisions" ADD CONSTRAINT "ppc_decisions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_scans" ADD CONSTRAINT "opportunity_scans_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asin_snapshots" ADD CONSTRAINT "asin_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asin_snapshots" ADD CONSTRAINT "asin_snapshots_scan_id_fkey" FOREIGN KEY ("scan_id") REFERENCES "opportunity_scans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_niches" ADD CONSTRAINT "opportunity_niches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_niches" ADD CONSTRAINT "opportunity_niches_scan_id_fkey" FOREIGN KEY ("scan_id") REFERENCES "opportunity_scans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_briefs" ADD CONSTRAINT "opportunity_briefs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_briefs" ADD CONSTRAINT "opportunity_briefs_niche_id_fkey" FOREIGN KEY ("niche_id") REFERENCES "opportunity_niches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_watchlist_items" ADD CONSTRAINT "opportunity_watchlist_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_watchlist_items" ADD CONSTRAINT "opportunity_watchlist_items_niche_id_fkey" FOREIGN KEY ("niche_id") REFERENCES "opportunity_niches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "niche_score_snapshots" ADD CONSTRAINT "niche_score_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "niche_score_snapshots" ADD CONSTRAINT "niche_score_snapshots_niche_id_fkey" FOREIGN KEY ("niche_id") REFERENCES "opportunity_niches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "niche_compare_sessions" ADD CONSTRAINT "niche_compare_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_cost_profiles" ADD CONSTRAINT "sku_cost_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_profit_snapshots" ADD CONSTRAINT "sku_profit_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profit_anomalies" ADD CONSTRAINT "profit_anomalies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profit_anomalies" ADD CONSTRAINT "profit_anomalies_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "sku_profit_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_drafts" ADD CONSTRAINT "listing_drafts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_audit_reports" ADD CONSTRAINT "listing_audit_reports_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tool_call_spans" ADD CONSTRAINT "tool_call_spans_run_trace_id_fkey" FOREIGN KEY ("run_trace_id") REFERENCES "agent_run_traces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_mcp_tool_call" ADD CONSTRAINT "custom_mcp_tool_call_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "custom_mcp_tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "personal_access_tokens" ADD CONSTRAINT "personal_access_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prompt_library_versions" ADD CONSTRAINT "prompt_library_versions_prompt_id_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompt_library_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prompt_ab_tests" ADD CONSTRAINT "prompt_ab_tests_prompt_id_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompt_library_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "marketplace_installs" ADD CONSTRAINT "marketplace_installs_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "marketplace_listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message_events" ADD CONSTRAINT "chat_message_events_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "chat_integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "a2a_messages" ADD CONSTRAINT "a2a_messages_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "a2a_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "workflow_dead_letters_run_node_unique" RENAME TO "workflow_dead_letters_run_id_node_id_key";

-- RenameIndex
ALTER INDEX "workflow_dead_letters_tenant_status_idx" RENAME TO "workflow_dead_letters_tenant_id_status_created_at_idx";

-- RenameIndex
ALTER INDEX "workflow_dead_letters_workflow_status_idx" RENAME TO "workflow_dead_letters_workflow_id_status_idx";

-- RenameIndex
ALTER INDEX "workflow_signals_run_idx" RENAME TO "workflow_signals_run_id_consumed_created_at_idx";

-- RenameIndex
ALTER INDEX "workflow_signals_tenant_kind_idx" RENAME TO "workflow_signals_tenant_id_kind_created_at_idx";

-- RenameIndex
ALTER INDEX "workflow_wait_tokens_run_node_idx" RENAME TO "workflow_wait_tokens_run_id_node_id_idx";

-- RenameIndex
ALTER INDEX "workflow_wait_tokens_tenant_key_idx" RENAME TO "workflow_wait_tokens_tenant_id_token_key_resolved_idx";
