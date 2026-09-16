-- 品类调研 (Category Research) 模块 —— 4 张表

-- CreateTable
CREATE TABLE "category_research_project" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "marketplace" TEXT NOT NULL DEFAULT 'US',
    "tag_schema" TEXT NOT NULL DEFAULT 'dresser',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "config" JSONB,
    "stats" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "category_research_project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_research_snapshot" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "year_month" TEXT NOT NULL,
    "rank" INTEGER,
    "brand" TEXT,
    "title" TEXT,
    "detail_url" TEXT,
    "image_url" TEXT,
    "price" DECIMAL(12,2),
    "monthly_units" INTEGER,
    "monthly_revenue" DECIMAL(14,2),
    "listing_date" TIMESTAMP(3),
    "raw" JSONB,
    "source" TEXT NOT NULL DEFAULT 'sellersprite',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "category_research_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_research_record" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "asin" TEXT NOT NULL,
    "brand" TEXT,
    "title" TEXT,
    "detail_url" TEXT,
    "image_url" TEXT,
    "first_seen" TEXT,
    "last_seen" TEXT,
    "months_count" INTEGER NOT NULL DEFAULT 0,
    "listing_date" TIMESTAMP(3),
    "is_new" BOOLEAN,
    "tags" JSONB,
    "tag_status" TEXT NOT NULL DEFAULT 'pending',
    "tag_confidence" DOUBLE PRECISION,
    "enrich_source" TEXT,
    "needs_review" BOOLEAN NOT NULL DEFAULT false,
    "monthly" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "category_research_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_research_report" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'full',
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "category_research_report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "category_research_project_tenant_id_created_at_idx" ON "category_research_project"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "category_research_snapshot_project_id_asin_year_month_key" ON "category_research_snapshot"("project_id", "asin", "year_month");
CREATE INDEX "category_research_snapshot_project_id_year_month_idx" ON "category_research_snapshot"("project_id", "year_month");
CREATE INDEX "category_research_snapshot_project_id_asin_idx" ON "category_research_snapshot"("project_id", "asin");

-- CreateIndex
CREATE UNIQUE INDEX "category_research_record_project_id_asin_key" ON "category_research_record"("project_id", "asin");
CREATE INDEX "category_research_record_project_id_tag_status_idx" ON "category_research_record"("project_id", "tag_status");
CREATE INDEX "category_research_record_project_id_needs_review_idx" ON "category_research_record"("project_id", "needs_review");

-- CreateIndex
CREATE INDEX "category_research_report_project_id_created_at_idx" ON "category_research_report"("project_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "category_research_snapshot" ADD CONSTRAINT "category_research_snapshot_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "category_research_project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "category_research_record" ADD CONSTRAINT "category_research_record_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "category_research_project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "category_research_report" ADD CONSTRAINT "category_research_report_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "category_research_project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
