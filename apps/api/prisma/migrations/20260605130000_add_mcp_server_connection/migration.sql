-- 外部 MCP server 连接 —— 1 张表

-- CreateTable
CREATE TABLE "mcp_server_connection" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "transport" TEXT NOT NULL DEFAULT 'streamable_http',
    "auth_header" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "last_error" TEXT,
    "tool_count" INTEGER NOT NULL DEFAULT 0,
    "tools" JSONB,
    "server_info" JSONB,
    "last_connected_at" TIMESTAMP(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mcp_server_connection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_server_connection_tenant_id_name_key" ON "mcp_server_connection"("tenant_id", "name");
CREATE INDEX "mcp_server_connection_tenant_id_enabled_idx" ON "mcp_server_connection"("tenant_id", "enabled");
