-- Stream F: Workflow Analytics + Alert rules
-- Adds WorkflowAlertRule / WorkflowAlertFiring + supporting enums.

CREATE TYPE "WorkflowAlertRuleKind" AS ENUM ('failure_rate', 'sla_breach', 'dlq_growth', 'dead_trigger');
CREATE TYPE "WorkflowAlertSeverity" AS ENUM ('info', 'warning', 'critical');

CREATE TABLE "workflow_alert_rules" (
  "id"            UUID PRIMARY KEY,
  "tenant_id"     UUID NOT NULL,
  "workflow_id"   UUID,
  "name"          TEXT NOT NULL,
  "kind"          "WorkflowAlertRuleKind" NOT NULL,
  "severity"      "WorkflowAlertSeverity" NOT NULL DEFAULT 'warning',
  "enabled"       BOOLEAN NOT NULL DEFAULT TRUE,
  "window_min"    INTEGER NOT NULL DEFAULT 60,
  "threshold"     DOUBLE PRECISION NOT NULL,
  "min_samples"   INTEGER NOT NULL DEFAULT 5,
  "cooldown_min"  INTEGER NOT NULL DEFAULT 60,
  "config"        JSONB NOT NULL DEFAULT '{}'::jsonb,
  "last_eval_at"  TIMESTAMPTZ,
  "last_fired_at" TIMESTAMPTZ,
  "created_by"    UUID,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX "workflow_alert_rules_tenant_id_enabled_idx"
  ON "workflow_alert_rules"("tenant_id", "enabled");
CREATE INDEX "workflow_alert_rules_workflow_id_enabled_idx"
  ON "workflow_alert_rules"("workflow_id", "enabled");

CREATE TABLE "workflow_alert_firings" (
  "id"              UUID PRIMARY KEY,
  "rule_id"         UUID NOT NULL REFERENCES "workflow_alert_rules"("id") ON DELETE CASCADE,
  "tenant_id"       UUID NOT NULL,
  "workflow_id"     UUID,
  "severity"        "WorkflowAlertSeverity" NOT NULL,
  "message"         TEXT NOT NULL,
  "observed_val"    DOUBLE PRECISION NOT NULL,
  "threshold"       DOUBLE PRECISION NOT NULL,
  "window_min"      INTEGER NOT NULL,
  "context"         JSONB,
  "notification_id" TEXT,
  "fired_at"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX "workflow_alert_firings_rule_id_fired_at_idx"
  ON "workflow_alert_firings"("rule_id", "fired_at" DESC);
CREATE INDEX "workflow_alert_firings_tenant_id_fired_at_idx"
  ON "workflow_alert_firings"("tenant_id", "fired_at" DESC);
