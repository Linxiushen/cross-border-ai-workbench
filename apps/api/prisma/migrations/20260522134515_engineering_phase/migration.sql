-- CreateEnum
CREATE TYPE "MemoryCategory" AS ENUM ('preference', 'brand', 'market', 'product', 'template', 'fact', 'other');

-- CreateTable
CREATE TABLE "user_memories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "category" "MemoryCategory" NOT NULL DEFAULT 'other',
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_memories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID,
    "user_id" UUID,
    "action" TEXT NOT NULL,
    "resource" TEXT,
    "resource_id" TEXT,
    "status" INTEGER NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "trace_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_quotas" (
    "tenant_id" UUID NOT NULL,
    "daily_credit_cap" INTEGER NOT NULL,
    "monthly_credit_cap" INTEGER NOT NULL,
    "notes" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_quotas_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "credit_usage_daily" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "total_spent" INTEGER NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_usage_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_reports" (
    "id" BIGSERIAL NOT NULL,
    "ran_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenants_checked" INTEGER NOT NULL,
    "mismatches_found" INTEGER NOT NULL,
    "details" JSONB,

    CONSTRAINT "reconciliation_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_memories_tenant_id_category_idx" ON "user_memories"("tenant_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "user_memories_tenant_id_user_id_key_key" ON "user_memories"("tenant_id", "user_id", "key");

-- CreateIndex
CREATE INDEX "audit_log_tenant_id_created_at_idx" ON "audit_log"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_log_action_created_at_idx" ON "audit_log"("action", "created_at" DESC);

-- CreateIndex
CREATE INDEX "credit_usage_daily_day_idx" ON "credit_usage_daily"("day");

-- CreateIndex
CREATE UNIQUE INDEX "credit_usage_daily_tenant_id_day_key" ON "credit_usage_daily"("tenant_id", "day");
