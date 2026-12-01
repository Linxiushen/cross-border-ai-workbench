CREATE TABLE "info_sources" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'feed',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "in_opening" BOOLEAN NOT NULL DEFAULT true,
    "snapshot" JSONB NOT NULL DEFAULT '[]',
    "feed_title" TEXT,
    "etag" TEXT,
    "last_modified" TEXT,
    "last_fetched_at" TIMESTAMP(3),
    "next_refresh_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "config_version" INTEGER NOT NULL DEFAULT 1,
    "refresh_token" UUID,
    "refresh_lease_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "info_sources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "info_sources_kind_check" CHECK ("kind" IN ('feed', 'video', 'audio', 'link')),
    CONSTRAINT "info_sources_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "info_sources_tenant_id_url_key" ON "info_sources"("tenant_id", "url");
CREATE INDEX "info_sources_enabled_next_refresh_at_idx" ON "info_sources"("enabled", "next_refresh_at");
