-- CreateEnum
CREATE TYPE "EvalRunStatus" AS ENUM ('running', 'done', 'failed');

-- CreateEnum
CREATE TYPE "DsarKind" AS ENUM ('export', 'deletion');

-- CreateEnum
CREATE TYPE "DsarStatus" AS ENUM ('requested', 'processing', 'ready', 'expired', 'done');

-- CreateEnum
CREATE TYPE "IdpType" AS ENUM ('saml', 'oidc');

-- CreateTable
CREATE TABLE "eval_datasets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cases" JSONB NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_datasets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "dataset_id" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "agent_runtime" TEXT NOT NULL,
    "status" "EvalRunStatus" NOT NULL DEFAULT 'running',
    "total_cases" INTEGER NOT NULL DEFAULT 0,
    "passed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "avg_score" DOUBLE PRECISION,
    "results" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "eval_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dsar_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "DsarKind" NOT NULL,
    "status" "DsarStatus" NOT NULL DEFAULT 'requested',
    "download_url" TEXT,
    "download_expires_at" TIMESTAMP(3),
    "error_msg" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "dsar_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idp_configs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "IdpType" NOT NULL,
    "issuer" TEXT,
    "client_id" TEXT,
    "client_secret" TEXT,
    "entry_point" TEXT,
    "cert" TEXT,
    "email_domain" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idp_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benchmark_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "task_id" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "models" TEXT[],
    "results" JSONB NOT NULL,
    "winner_model" TEXT,
    "total_cost_usd" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benchmark_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attribution_events" (
    "id" BIGSERIAL NOT NULL,
    "visitor_id" TEXT NOT NULL,
    "user_id" UUID,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_content" TEXT,
    "referer" TEXT,
    "landing_path" TEXT,
    "event" TEXT NOT NULL,
    "amount_cents" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attribution_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "eval_datasets_tenant_id_created_at_idx" ON "eval_datasets"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "eval_runs_dataset_id_started_at_idx" ON "eval_runs"("dataset_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "dsar_requests_tenant_id_user_id_idx" ON "dsar_requests"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "idp_configs_email_domain_key" ON "idp_configs"("email_domain");

-- CreateIndex
CREATE INDEX "benchmark_runs_tenant_id_created_at_idx" ON "benchmark_runs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "attribution_events_utm_source_created_at_idx" ON "attribution_events"("utm_source", "created_at" DESC);

-- CreateIndex
CREATE INDEX "attribution_events_visitor_id_idx" ON "attribution_events"("visitor_id");

-- AddForeignKey
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "eval_datasets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
