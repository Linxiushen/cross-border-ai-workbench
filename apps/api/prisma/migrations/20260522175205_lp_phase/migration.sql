-- CreateEnum
CREATE TYPE "ImportSource" AS ENUM ('shopify_products_csv', 'shopify_orders_csv', 'amazon_listings_csv', 'amazon_business_report_csv', 'generic_csv');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('pending', 'parsing', 'importing', 'done', 'failed');

-- CreateTable
CREATE TABLE "import_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "source" "ImportSource" NOT NULL,
    "filename" TEXT NOT NULL,
    "asset_id" UUID,
    "status" "ImportStatus" NOT NULL DEFAULT 'pending',
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "imported_rows" INTEGER NOT NULL DEFAULT 0,
    "failed_rows" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB,
    "mapping" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imported_products" (
    "id" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "import_job_id" UUID NOT NULL,
    "external_id" TEXT NOT NULL,
    "source" "ImportSource" NOT NULL,
    "title" TEXT,
    "sku" TEXT,
    "price" DECIMAL(10,2),
    "currency" TEXT,
    "inventory" INTEGER,
    "image_url" TEXT,
    "raw" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "imported_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "graph" JSONB NOT NULL,
    "is_shared" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_jobs_tenant_id_created_at_idx" ON "import_jobs"("tenant_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "imported_products_tenant_id_source_idx" ON "imported_products"("tenant_id", "source");

-- CreateIndex
CREATE UNIQUE INDEX "imported_products_tenant_id_source_external_id_key" ON "imported_products"("tenant_id", "source", "external_id");

-- CreateIndex
CREATE INDEX "workflow_templates_tenant_id_updated_at_idx" ON "workflow_templates"("tenant_id", "updated_at" DESC);
