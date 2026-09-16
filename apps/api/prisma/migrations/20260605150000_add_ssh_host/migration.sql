-- SSH 主机 + 命令审计日志 —— 2 张表

-- CreateTable
CREATE TABLE "ssh_host" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "alias" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 22,
    "username" TEXT NOT NULL,
    "auth_type" TEXT NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "passphrase_enc" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_used_at" TIMESTAMP(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ssh_host_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ssh_command_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "command" TEXT NOT NULL,
    "exit_code" INTEGER,
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "duration_ms" INTEGER NOT NULL,
    "error" TEXT,
    "ran_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ssh_command_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ssh_host_tenant_id_alias_key" ON "ssh_host"("tenant_id", "alias");
CREATE INDEX "ssh_host_tenant_id_enabled_idx" ON "ssh_host"("tenant_id", "enabled");

-- CreateIndex
CREATE INDEX "ssh_command_log_host_id_ran_at_idx" ON "ssh_command_log"("host_id", "ran_at" DESC);
CREATE INDEX "ssh_command_log_tenant_id_ran_at_idx" ON "ssh_command_log"("tenant_id", "ran_at" DESC);

-- AddForeignKey
ALTER TABLE "ssh_command_log" ADD CONSTRAINT "ssh_command_log_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "ssh_host"("id") ON DELETE CASCADE ON UPDATE CASCADE;
