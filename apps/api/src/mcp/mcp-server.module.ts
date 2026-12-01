import { Module } from '@nestjs/common';
import { McpServerController } from './mcp-server.controller';
import { McpServerService } from './mcp-server.service';
import { McpPatGuard } from './mcp-pat.guard';
import { ApiTokenModule } from '../modules/api-token/api-token.module';
import { AgentObservabilityModule } from '../modules/agent-observability/agent-observability.module';
import { AgentRunLeaseModule } from '../modules/agent/runtime/agent-run-lease.module';

/**
 * McpServerModule — exposes Neptune as a standards-compliant MCP server.
 *
 * Why a separate module from MCPModule?
 *   - MCPModule is the *internal* tool registry: it lives in @Global() scope
 *     so every feature module can `register` a tool at startup. That module
 *     has no controllers facing third-party traffic.
 *   - McpServerModule is the *external* HTTP surface: PAT-guarded /mcp/*
 *     endpoints, session bookkeeping, manifest serving. It depends on the
 *     registry but doesn't extend it.
 *
 * Bringing in:
 *   - ApiTokenModule — needed for ApiTokenService inside McpPatGuard.
 *   - AgentObservabilityModule — TraceRecorderService so MCP invocations show
 *     up in the existing AgentRunTrace + ToolCallSpan tables.
 *
 * MCPRegistry itself comes from the @Global() MCPModule, so we don't need
 * to import it explicitly.
 */
@Module({
  imports: [ApiTokenModule, AgentObservabilityModule, AgentRunLeaseModule],
  controllers: [McpServerController],
  providers: [McpServerService, McpPatGuard],
  exports: [McpServerService],
})
export class McpServerModule {}
