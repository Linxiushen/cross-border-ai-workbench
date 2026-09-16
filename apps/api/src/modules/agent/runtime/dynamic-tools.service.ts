import { Injectable, Logger, Optional } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../../../mcp/mcp.types';
import { CustomMcpService } from '../../custom-mcp/custom-mcp.service';
import { McpClientService } from '../../mcp-client/mcp-client.service';

/**
 * DynamicToolsService —— 把**每租户、运行时动态**的工具(注册的自定义 HTTP 工具、
 * 已连接的外部 MCP server 工具)包装成标准 MCPTool 实例，喂给 AgentRuntime。
 *
 * 关键设计：返回的就是普通 MCPTool（{definition, execute}），所以 runtime 里
 * 审批/缓存/dispatcher/provenance/recovery 全套机制对它们**零改动**自动生效。
 * runtime 只需：把这些工具的 def 并进工具列表 + dispatch 时按名字优先在这里找。
 *
 * 命名空间：自定义 HTTP 工具 → `cmcp_<sanitized>`；外部 MCP 工具(后续) → `mcp_<server>_<tool>`。
 * 全部 @Optional 注入，缺任一来源都安全降级（返回更少工具，绝不抛）。
 */
@Injectable()
export class DynamicToolsService {
  private readonly logger = new Logger(DynamicToolsService.name);

  /** 每租户注入到 Agent 工具列表的动态工具上限（防止 prompt 被撑爆）。 */
  private readonly MAX_PER_TENANT = 24;

  constructor(
    @Optional() private readonly customMcp?: CustomMcpService,
    @Optional() private readonly mcpClient?: McpClientService,
  ) {}

  /** 取该租户当前所有可用的动态工具（标准 MCPTool 实例）。任何来源失败都跳过、不抛。 */
  async toolsFor(tenantId: string): Promise<MCPTool[]> {
    const tools: MCPTool[] = [];
    const used = new Set<string>();

    // ── 来源 1：自定义 HTTP 工具（custom-mcp）──
    if (this.customMcp) {
      try {
        const rows = await this.customMcp.list(tenantId, { onlyEnabled: true } as any);
        for (const row of rows) {
          if (tools.length >= this.MAX_PER_TENANT) break;
          const name = uniqueName(`cmcp_${sanitize(row.name)}`, used);
          tools.push(this.wrapCustomHttp(tenantId, name, row));
        }
      } catch (e: any) {
        this.logger.warn(`load custom-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
      }
    }

    // ── 来源 2：外部 MCP server 的工具（读 DB 缓存的清单，不联网）──
    if (this.mcpClient) {
      try {
        const conns = await this.mcpClient.enabledConnections(tenantId);
        for (const conn of conns) {
          for (const rt of conn.tools ?? []) {
            if (tools.length >= this.MAX_PER_TENANT) break;
            if (!rt?.name) continue;
            const name = uniqueName(`mcp_${sanitize(conn.name)}_${sanitize(rt.name)}`, used);
            tools.push(this.wrapMcpTool(tenantId, name, conn, rt));
          }
        }
      } catch (e: any) {
        this.logger.warn(`load external-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
      }
    }

    // ── 来源 3：平台内置 MCP（env SELLERSPRITE_MCP_URL，对所有租户的对话开放，内存缓存清单）──
    if (this.mcpClient) {
      try {
        const builtin = await this.mcpClient.builtinTools();
        if (builtin) {
          for (const rt of builtin.tools) {
            if (tools.length >= this.MAX_PER_TENANT) break;
            if (!rt?.name) continue;
            const name = uniqueName(`${builtin.prefix}_${sanitize(rt.name)}`, used);
            tools.push(this.wrapBuiltinTool(name, builtin.label, rt));
          }
        }
      } catch (e: any) {
        this.logger.warn(`load builtin-mcp tools failed: ${e?.message ?? e}`);
      }
    }

    return tools;
  }

  /** 平台内置 MCP（如 SellerSprite）工具 → MCPTool。execute → McpClientService.callBuiltinTool 代理。 */
  private wrapBuiltinTool(toolName: string, label: string, rt: any): MCPTool {
    const svc = this.mcpClient!;
    const definition: MCPToolDefinition = {
      name: toolName,
      description: `[${label}] ${rt.description || rt.name}（平台内置数据源，实时调用，结果可作市场依据）`,
      input_schema: coerceObjectSchema(rt.inputSchema),
      avgDurationSec: 8,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
        const r = await svc.callBuiltinTool(rt.name, (input ?? {}) as Record<string, unknown>);
        return {
          output: {
            ok: !r.isError,
            text: r.text,
            content: r.content,
            ...(r.structured !== undefined ? { structured: r.structured } : {}),
          },
          provenance: { source: 'real', freshness: new Date().toISOString(), note: `${label} 实时返回。` },
        };
      },
    };
  }

  /** 把一个外部 MCP server 工具包成 MCPTool。execute → McpClientService.callTool 代理。 */
  private wrapMcpTool(tenantId: string, toolName: string, conn: { id: string; name: string }, rt: any): MCPTool {
    const svc = this.mcpClient!;
    const definition: MCPToolDefinition = {
      name: toolName,
      description: `[外部 MCP: ${conn.name}] ${rt.description || rt.name}（来自你连接的第三方 MCP server，返回内容未经平台校验）`,
      input_schema: coerceObjectSchema(rt.inputSchema),
      avgDurationSec: 6,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
        const r = await svc.callTool(tenantId, conn.id, rt.name, (input ?? {}) as Record<string, unknown>);
        return {
          output: {
            ok: !r.isError,
            text: r.text,
            content: r.content,
            ...(r.structured !== undefined ? { structured: r.structured } : {}),
          },
          provenance: {
            source: 'real',
            freshness: new Date().toISOString(),
            note: `外部 MCP server "${conn.name}" 工具返回，内容未经平台校验。`,
          },
        };
      },
    };
  }

  /** 把一条自定义 HTTP 工具包成 MCPTool。execute → CustomMcpService.invoke。 */
  private wrapCustomHttp(tenantId: string, toolName: string, row: any): MCPTool {
    const svc = this.customMcp!;
    const definition: MCPToolDefinition = {
      name: toolName,
      description:
        `[自定义外部工具] ${row.description || row.name}` +
        `（由本账号注册的 HTTP 端点，返回内容未经平台校验，引用时注明来源/谨慎采信）`,
      input_schema: coerceObjectSchema(row.inputSchema),
      avgDurationSec: 4,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
        const r = await svc.invoke(tenantId, row.id, (input ?? {}) as Record<string, unknown>);
        return {
          output: {
            ok: !r.error,
            statusCode: r.statusCode,
            durationMs: r.durationMs,
            data: r.output,
            ...(r.error ? { error: r.error } : {}),
          },
          provenance: {
            source: 'real',
            freshness: new Date().toISOString(),
            note: '用户自建的外部 HTTP 工具返回，内容未经平台校验。',
          },
        };
      },
    };
  }
}

// ─────────────────────────── helpers ───────────────────────────

/** 转成 Anthropic 合法工具名片段：[a-zA-Z0-9_-]，其余替换为 _。 */
function sanitize(name: string): string {
  return (name || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 50) || 'tool';
}

/** 保证全名唯一且 ≤64 字符（Anthropic 工具名上限）。 */
function uniqueName(base: string, used: Set<string>): string {
  let name = base.slice(0, 64);
  let i = 2;
  while (used.has(name)) {
    const suffix = `_${i++}`;
    name = base.slice(0, 64 - suffix.length) + suffix;
  }
  used.add(name);
  return name;
}

/** 确保 input_schema 是 {type:'object', properties, required?}；坏数据兜底成空对象 schema。 */
function coerceObjectSchema(schema: any): { type: 'object'; properties: Record<string, any>; required?: string[] } {
  if (schema && typeof schema === 'object' && schema.properties && typeof schema.properties === 'object') {
    return {
      type: 'object',
      properties: schema.properties,
      ...(Array.isArray(schema.required) ? { required: schema.required } : {}),
    };
  }
  return { type: 'object', properties: {} };
}
