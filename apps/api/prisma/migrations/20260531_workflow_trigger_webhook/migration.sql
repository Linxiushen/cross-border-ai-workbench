-- Stream B — Trigger fan-in: webhook inbound + event-bus subscribe.
--
-- WorkflowTrigger gains the few columns needed to:
--   1. Mount inbound webhooks at POST /workflow-engine/hooks/:token
--      (`webhook_token` is the public slug, `hmac_secret` is the optional
--      shared secret for HMAC-SHA256 body signing).
--   2. Subscribe to in-process bus events by name (`event_name` is the
--      bus event id; selects what fires the trigger).
--   3. Track fire history for the management UI (`last_fired_at`, `fired_count`).
--
-- All columns are nullable (or default 0) so existing rows keep working.

ALTER TABLE "workflow_triggers"
  ADD COLUMN IF NOT EXISTS "webhook_token" TEXT,
  ADD COLUMN IF NOT EXISTS "hmac_secret"   TEXT,
  ADD COLUMN IF NOT EXISTS "event_name"    TEXT,
  ADD COLUMN IF NOT EXISTS "last_fired_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "fired_count"   INTEGER NOT NULL DEFAULT 0;

-- `webhook_token` is the public URL slug — must be globally unique so we can
-- look up a trigger by token alone (the receiver has no tenant context).
CREATE UNIQUE INDEX IF NOT EXISTS "workflow_triggers_webhook_token_key"
  ON "workflow_triggers" ("webhook_token");

-- Fast lookup for the event subscriber: given (kind='event', eventName=X, enabled=true)
-- find every trigger that should fire.
CREATE INDEX IF NOT EXISTS "workflow_triggers_kind_event_name_enabled_idx"
  ON "workflow_triggers" ("kind", "event_name", "enabled");
