import { ForbiddenException, Injectable, Logger, Optional } from '@nestjs/common';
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
    const groups: MCPTool[][] = [];
    const used = new Set<string>();

    // These inventories are independent. Load them together, then wrap in a
    // stable order so completion timing cannot change names or quota allocation.
    const [customRows, connections, builtin] = await Promise.all([
      this.customMcp?.list(tenantId, { onlyEnabled: true } as any).catch((e) => {
        this.logger.warn(`load custom-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
        return [];
      }) ?? [],
      this.mcpClient?.enabledConnections(tenantId).catch((e) => {
        this.logger.warn(`load external-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
        return [];
      }) ?? [],
      this.mcpClient?.builtinTools().catch((e) => {
        this.logger.warn(`load builtin-mcp tools failed: ${e?.message ?? e}`);
        return null;
      }) ?? null,
    ]);

    // ── 来源 1：自定义 HTTP 工具（custom-mcp）──
    if (this.customMcp) {
      try {
        const custom: MCPTool[] = [];
        groups.push(custom);
        for (const row of customRows) {
          if (row.enabled === false || row.credentialState === 'requires_resave') continue;
          if (custom.length >= this.MAX_PER_TENANT) break;
          const name = uniqueName(`cmcp_${sanitize(row.name)}`, used);
          custom.push(this.wrapCustomHttp(tenantId, name, row));
        }
      } catch (e: any) {
        this.logger.warn(`load custom-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
      }
    }

    // ── 来源 2：外部 MCP server 的工具（读 DB 缓存的清单，不联网）──
    if (this.mcpClient) {
      try {
        for (const conn of connections) {
          if ((conn as any).enabled === false || ((conn as any).status && (conn as any).status !== 'connected')) continue;
          const remote: MCPTool[] = [];
          groups.push(remote);
          for (const rt of conn.tools ?? []) {
            if (remote.length >= this.MAX_PER_TENANT) break;
            if (!rt?.name) continue;
            const name = uniqueName(`mcp_${sanitize(conn.name)}_${sanitize(rt.name)}`, used);
            remote.push(this.wrapMcpTool(tenantId, name, conn, rt));
          }
        }
      } catch (e: any) {
        this.logger.warn(`load external-mcp tools failed tenant=${tenantId}: ${e?.message ?? e}`);
      }
    }

    // ── 来源 3：平台内置 MCP（env SELLERSPRITE_MCP_URL，对所有租户的对话开放，内存缓存清单）──
    if (this.mcpClient) {
      try {
        if (builtin) {
          const platform: MCPTool[] = [];
          groups.push(platform);
          for (const rt of builtin.tools) {
            if (platform.length >= this.MAX_PER_TENANT) break;
            if (!rt?.name) continue;
            const name = uniqueName(`${builtin.prefix}_${sanitize(rt.name)}`, used);
            platform.push(this.wrapBuiltinTool(name, builtin.label, rt));
          }
        }
      } catch (e: any) {
        this.logger.warn(`load builtin-mcp tools failed: ${e?.message ?? e}`);
      }
    }

    // One source cannot consume every slot before later connections are seen.
    for (let index = 0; index < this.MAX_PER_TENANT && tools.length < this.MAX_PER_TENANT; index++) {
      for (const group of groups) {
        if (tools.length >= this.MAX_PER_TENANT) break;
        if (group[index]) tools.push(group[index]);
      }
    }
    return tools;
  }

  /** 平台内置 MCP（如 SellerSprite）工具 → MCPTool。execute → McpClientService.callBuiltinTool 代理。 */
  private wrapBuiltinTool(toolName: string, label: string, rt: any): MCPTool {
    const svc = this.mcpClient!;
    const definition: MCPToolDefinition = {
      name: toolName,
      description: `[${label}] ${rt.description || rt.name}（需部署者配置并验证上游凭据；核对实际返回的数据来源与时效）`,
      requiresApproval: true,
      ...(rt.annotations ? { remoteAnnotations: { ...rt.annotations } } : {}),
      input_schema: coerceObjectSchema(rt.inputSchema),
      avgDurationSec: 8,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
        ctx.signal?.throwIfAborted();
        const r = await svc.callBuiltinTool(rt.name, (input ?? {}) as Record<string, unknown>, ctx.signal);
        ctx.signal?.throwIfAborted();
        if (r.isError) throw new Error('平台 MCP 工具返回执行错误，请检查连接调用日志');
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
  private wrapMcpTool(tenantId: string, toolName: string, conn: { id: string; name: string; revision?: string }, rt: any): MCPTool {
    const svc = this.mcpClient!;
    const definition: MCPToolDefinition = {
      name: toolName,
      description: `[外部 MCP: ${conn.name}] ${rt.description || rt.name}（来自你连接的第三方 MCP server，返回内容未经平台校验）`,
      // Third-party readOnlyHint is retained as a hint, never an authorization.
      requiresApproval: true,
      ...(rt.annotations ? { remoteAnnotations: { ...rt.annotations } } : {}),
      input_schema: coerceObjectSchema(rt.inputSchema),
      avgDurationSec: 6,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
        if (ctx.tenantId !== tenantId) throw new ForbiddenException('tool tenant mismatch');
        ctx.signal?.throwIfAborted();
        const r = await svc.callTool(tenantId, conn.id, rt.name, (input ?? {}) as Record<string, unknown>, ctx.signal, conn.revision);
        ctx.signal?.throwIfAborted();
        if (r.isError) throw new Error('外部 MCP 工具返回执行错误，请检查连接调用日志');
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
      requiresApproval: true,
      input_schema: coerceObjectSchema(row.inputSchema),
      avgDurationSec: 4,
      preferredTier: 'haiku',
      complexity: 'low',
    };
    return {
      definition,
      async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
        if (ctx.tenantId !== tenantId) throw new ForbiddenException('tool tenant mismatch');
        ctx.signal?.throwIfAborted();
        const revision = row.revision ?? (row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt);
        const r = await svc.invoke(tenantId, row.id, (input ?? {}) as Record<string, unknown>, ctx.signal, revision);
        ctx.signal?.throwIfAborted();
        if (r.error) throw new Error('自定义 HTTP 工具执行失败，请检查连接调用日志');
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
function coerceObjectSchema(schema: any): MCPToolDefinition['input_schema'] {
  if (schema && typeof schema === 'object' && !Array.isArray(schema) && (schema.type === 'object' || (schema.properties && typeof schema.properties === 'object'))) {
    // Preserve allOf/anyOf/$defs/additionalProperties and nested validation.
    const copy = structuredClone(schema);
    return { ...copy, type: 'object', properties: copy.properties ?? {} };
  }
  return { type: 'object', properties: {} };
}
