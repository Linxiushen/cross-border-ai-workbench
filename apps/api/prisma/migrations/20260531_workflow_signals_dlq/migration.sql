-- Stream A: Workflow engine durability — signals, wait-tokens, dead-letter queue.
--
-- 1. Extend enums to support paused/waiting run states and the new step states.
-- 2. Add new enums for signal kinds and dead-letter status.
-- 3. Extend workflow_runs with parent (sub-workflow), signal_epoch, paused_at, waiting_until.
-- 4. Create workflow_signals (cancel/pause/resume/event audit log).
-- 5. Create workflow_wait_tokens (per-run token for wait_event nodes).
-- 6. Create workflow_dead_letters (post-retry failure capture + replay link).

-- ── Enum extensions ─────────────────────────────────────────────
ALTER TYPE "WorkflowRunStatus" ADD VALUE IF NOT EXISTS 'paused';
ALTER TYPE "WorkflowRunStatus" ADD VALUE IF NOT EXISTS 'waiting';

ALTER TYPE "WorkflowStepStatus" ADD VALUE IF NOT EXISTS 'waiting';
ALTER TYPE "WorkflowStepStatus" ADD VALUE IF NOT EXISTS 'canceled';

-- ── New enums ───────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE "WorkflowSignalKind" AS ENUM ('cancel', 'pause', 'resume', 'event');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "WorkflowDeadLetterStatus" AS ENUM ('open', 'replaying', 'resolved', 'discarded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── workflow_runs additions ─────────────────────────────────────
ALTER TABLE "workflow_runs"
  ADD COLUMN IF NOT EXISTS "parent_run_id"  UUID,
  ADD COLUMN IF NOT EXISTS "parent_node_id" TEXT,
  ADD COLUMN IF NOT EXISTS "signal_epoch"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "paused_at"      TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "waiting_until"  TIMESTAMP(3);

ALTER TABLE "workflow_runs"
  ADD CONSTRAINT "workflow_runs_parent_run_id_fkey"
  FOREIGN KEY ("parent_run_id") REFERENCES "workflow_runs"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "workflow_runs_parent_run_id_idx"
  ON "workflow_runs" ("parent_run_id");

-- ── workflow_signals ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "workflow_signals" (
  "id"          UUID NOT NULL,
  "run_id"      UUID NOT NULL,
  "tenant_id"   UUID NOT NULL,
  "kind"        "WorkflowSignalKind" NOT NULL,
  "event_key"   TEXT,
  "payload"     JSONB,
  "source"      TEXT,
  "consumed"    BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumed_at" TIMESTAMP(3),

  CONSTRAINT "workflow_signals_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workflow_signals"
  ADD CONSTRAINT "workflow_signals_run_id_fkey"
  FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "workflow_signals_run_idx"
  ON "workflow_signals" ("run_id", "consumed", "created_at");
CREATE INDEX IF NOT EXISTS "workflow_signals_tenant_kind_idx"
  ON "workflow_signals" ("tenant_id", "kind", "created_at" DESC);

-- ── workflow_wait_tokens ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "workflow_wait_tokens" (
  "id"               UUID NOT NULL,
  "run_id"           UUID NOT NULL,
  "tenant_id"        UUID NOT NULL,
  "node_id"          TEXT NOT NULL,
  "token_key"        TEXT NOT NULL,
  "filter_expr"      TEXT,
  "expires_at"       TIMESTAMP(3),
  "resolved"         BOOLEAN NOT NULL DEFAULT FALSE,
  "resolved_at"      TIMESTAMP(3),
  "resolved_payload" JSONB,
  "created_at"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "workflow_wait_tokens_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workflow_wait_tokens"
  ADD CONSTRAINT "workflow_wait_tokens_run_id_fkey"
  FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "workflow_wait_tokens_tenant_key_idx"
  ON "workflow_wait_tokens" ("tenant_id", "token_key", "resolved");
CREATE INDEX IF NOT EXISTS "workflow_wait_tokens_run_node_idx"
  ON "workflow_wait_tokens" ("run_id", "node_id");

-- ── workflow_dead_letters ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS "workflow_dead_letters" (
  "id"            UUID NOT NULL,
  "tenant_id"     UUID NOT NULL,
  "workflow_id"   UUID NOT NULL,
  "run_id"        UUID NOT NULL,
  "node_id"       TEXT NOT NULL,
  "node_type"     TEXT NOT NULL,
  "error_code"    TEXT,
  "error_class"   TEXT,
  "error_message" TEXT NOT NULL,
  "attempts"      INTEGER NOT NULL DEFAULT 1,
  "inputs"        JSONB,
  "status"        "WorkflowDeadLetterStatus" NOT NULL DEFAULT 'open',
  "replay_run_id" UUID,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at"   TIMESTAMP(3),

  CONSTRAINT "workflow_dead_letters_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "workflow_dead_letters"
  ADD CONSTRAINT "workflow_dead_letters_workflow_fkey"
  FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_dead_letters"
  ADD CONSTRAINT "workflow_dead_letters_run_fkey"
  FOREIGN KEY ("run_id") REFERENCES "workflow_runs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS "workflow_dead_letters_run_node_unique"
  ON "workflow_dead_letters" ("run_id", "node_id");
CREATE INDEX IF NOT EXISTS "workflow_dead_letters_tenant_status_idx"
  ON "workflow_dead_letters" ("tenant_id", "status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "workflow_dead_letters_workflow_status_idx"
  ON "workflow_dead_letters" ("workflow_id", "status");
