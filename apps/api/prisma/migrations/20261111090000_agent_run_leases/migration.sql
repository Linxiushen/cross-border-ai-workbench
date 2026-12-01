ALTER TABLE "conversations"
  ADD COLUMN "active_run_id" UUID,
  ADD COLUMN "active_run_lease_until" TIMESTAMP(3);

CREATE TABLE "agent_run_leases" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMP(3),
  CONSTRAINT "agent_run_leases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_run_leases_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agent_run_leases_status_expires_at_idx" ON "agent_run_leases"("status", "expires_at");
CREATE INDEX "agent_run_leases_conversation_id_started_at_idx" ON "agent_run_leases"("conversation_id", "started_at" DESC);

ALTER TABLE "workstation_tasks" ADD COLUMN "agent_run_id" UUID;
ALTER TABLE "tool_approval_requests" ADD COLUMN "agent_run_id" UUID;
CREATE INDEX "workstation_tasks_agent_run_id_status_idx" ON "workstation_tasks"("agent_run_id", "status");
CREATE INDEX "tool_approval_requests_agent_run_id_status_idx" ON "tool_approval_requests"("agent_run_id", "status");

-- Deploy with old API workers stopped. An old process-local execution cannot
-- be proven alive or resumed safely; preserve all messages/artifacts and never
-- automatically replay a possibly completed external action.
UPDATE "workstation_tasks"
SET "status" = 'failed', "run_token" = NULL,
    "error" = '执行因服务升级中断；已有外部操作可能已完成，请核对产物后手动重试。',
    "finished_at" = CURRENT_TIMESTAMP, "updated_at" = CURRENT_TIMESTAMP,
    "version" = "version" + 1
WHERE "status" = 'running';
UPDATE "tool_approval_requests"
SET "status" = 'expired', "decided_at" = CURRENT_TIMESTAMP,
    "decision_note" = '原执行已中断；此审批不能用于后续执行。'
WHERE "status" = 'pending';
