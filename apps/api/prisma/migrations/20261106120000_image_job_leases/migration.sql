ALTER TABLE "image_jobs"
  ADD COLUMN "submission_state" TEXT NOT NULL DEFAULT 'not_submitted',
  ADD COLUMN "lease_token" UUID,
  ADD COLUMN "lease_until" TIMESTAMP(3),
  ADD COLUMN "attempt_count" INTEGER NOT NULL DEFAULT 0;

-- Legacy in-process workers might already have sent a paid POST. A missing
-- handle cannot prove that it is safe to submit again after the deployment.
UPDATE "image_jobs" SET "submission_state" = CASE
  WHEN "status" = 'done' THEN 'delivered'
  WHEN "provider_task_id" IS NOT NULL THEN 'accepted'
  WHEN "status" IN ('running', 'queued') THEN 'unknown'
  ELSE 'not_submitted'
END;

CREATE INDEX "image_jobs_status_lease_until_idx" ON "image_jobs"("status", "lease_until");
CREATE INDEX "image_jobs_task_activity_idx" ON "image_jobs"
  ("tenant_id", "user_id", ("inputs"->>'_workstationTaskId'), "queued_at" DESC);
