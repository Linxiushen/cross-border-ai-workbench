ALTER TABLE "image_jobs" ADD COLUMN "provider_task_id" TEXT, ADD COLUMN "provider_name" TEXT;
CREATE TABLE "workstation_projects" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sku" TEXT, "brand" TEXT, "marketplace" TEXT, "language" TEXT,
  "facts" TEXT NOT NULL DEFAULT '',
  "source_asset_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "workstation_projects_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "workstation_tasks" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "title" TEXT NOT NULL, "goal" TEXT NOT NULL, "template_key" TEXT NOT NULL,
  "mode" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'draft',
  "plan" TEXT NOT NULL, "plan_source" TEXT NOT NULL DEFAULT 'template',
  "version" INTEGER NOT NULL DEFAULT 1,
  "conversation_id" UUID, "run_token" UUID, "project_snapshot" JSONB,
  "error" TEXT, "started_at" TIMESTAMP(3), "finished_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "workstation_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workstation_tasks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "workstation_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "workstation_tasks_status_check" CHECK ("status" IN ('draft','ready','running','review','completed','failed','canceled')),
  CONSTRAINT "workstation_tasks_mode_check" CHECK ("mode" IN ('plan','execute')),
  CONSTRAINT "workstation_tasks_template_check" CHECK ("template_key" IN ('product-suite','listing-optimization','operations-report','custom'))
);
CREATE TABLE "workstation_artifacts" (
  "id" UUID NOT NULL, "task_id" UUID NOT NULL, "artifact_key" UUID NOT NULL,
  "version" INTEGER NOT NULL, "title" TEXT NOT NULL, "kind" TEXT NOT NULL,
  "content" JSONB NOT NULL, "source_type" TEXT NOT NULL,
  "source_message_id" UUID, "source_asset_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "review_status" TEXT NOT NULL DEFAULT 'pending', "review_note" TEXT,
  "reviewed_at" TIMESTAMP(3), "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "workstation_artifacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "workstation_artifacts_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "workstation_tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "workstation_artifacts_kind_check" CHECK ("kind" IN ('markdown','json','canvas','image')),
  CONSTRAINT "workstation_artifacts_review_check" CHECK ("review_status" IN ('pending','approved','changes_requested'))
);
CREATE INDEX "workstation_projects_tenant_id_user_id_updated_at_idx" ON "workstation_projects"("tenant_id", "user_id", "updated_at" DESC);
CREATE INDEX "workstation_tasks_tenant_id_user_id_updated_at_idx" ON "workstation_tasks"("tenant_id", "user_id", "updated_at" DESC);
CREATE INDEX "workstation_tasks_project_id_created_at_idx" ON "workstation_tasks"("project_id", "created_at" DESC);
CREATE UNIQUE INDEX "workstation_artifacts_task_id_artifact_key_version_key" ON "workstation_artifacts"("task_id", "artifact_key", "version");
CREATE INDEX "workstation_artifacts_task_id_created_at_idx" ON "workstation_artifacts"("task_id", "created_at");
