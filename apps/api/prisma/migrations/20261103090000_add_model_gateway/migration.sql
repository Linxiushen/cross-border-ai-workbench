CREATE TABLE "tenant_model_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "base_url" TEXT NOT NULL,
    "encrypted_api_key" TEXT,
    "key_hint" TEXT,
    "default_model" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "models" JSONB NOT NULL DEFAULT '[]',
    "health" TEXT NOT NULL DEFAULT 'untested',
    "last_tested_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tenant_model_connections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_model_connections_protocol_check" CHECK ("protocol" IN ('openai_chat_completions', 'anthropic_messages')),
    CONSTRAINT "tenant_model_connections_health_check" CHECK ("health" IN ('untested', 'ok', 'error'))
);

CREATE UNIQUE INDEX "tenant_model_connections_tenant_id_name_key" ON "tenant_model_connections"("tenant_id", "name");
CREATE INDEX "tenant_model_connections_tenant_id_enabled_idx" ON "tenant_model_connections"("tenant_id", "enabled");
ALTER TABLE "tenant_model_connections" ADD CONSTRAINT "tenant_model_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
