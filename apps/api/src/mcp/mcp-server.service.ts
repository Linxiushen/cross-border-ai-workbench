import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MCPRegistry } from './mcp.registry';
import { MCPToolContext, MCPToolDefinition, MCPToolResult } from './mcp.types';
import { PrismaService } from '../common/prisma.service';
import { TraceRecorderService } from '../modules/agent-observability/trace-recorder.service';
import { randomUUID } from 'node:crypto';
import { AgentRunLeaseService, AGENT_RUN_HEARTBEAT_MS } from '../modules/agent/runtime/agent-run-lease.service';

/**
 * McpServerService — Bridges Neptune's internal MCPRegistry to the
 * standards-compliant /mcp/* HTTP surface.
 *
 * Responsibilities:
 *   1. Manifest / tool listing with scope filtering.
 *   2. Session bookkeeping (`McpServerSession`) — one row per token/IP pair,
 *      bumped on every invoke. Lets the UI show "Claude Desktop · last seen 3m ago".
 *   3. Idempotency-key support to deduplicate retried tool calls within a
 *      short window — MCP hosts retry on network blips and we don't want a
 *      double image_generate to bill twice.
 *   4. Forwards invocations to MCPRegistry with a synthetic AgentRunTrace so
 *      observability stays consistent with the in-app agent.
 *
 * Scope filtering rules (deliberately coarse — the SDK splits capability,
 * not per-tool ACL):
 *   - `*`                → all tools
 *   - `mcp:invoke`       → all tools (matches the gate scope; opinionated)
 *   - `image:*`          → tools whose name starts with `image_`
 *   - `memory:*`         → tools whose name starts with `memory_` or `scratchpad_`
 *   - `tools:invoke`     → any tool
 *   - others             → only tools whose category matches
 *
 * If you need per-tool ACLs later, swap this for a registry-attached
 * `requiredScopes?: string[]` on MCPToolDefinition. Not done now to keep
 * registry changes out of this PR.
 */

const TOOL_GROUP_PREFIX: Array<{ prefix: string; group: string }> = [
  { prefix: 'image_', group: 'image' },
  { prefix: 'memory_', group: 'memory' },
  { prefix: 'scratchpad_', group: 'memory' },
  { prefix: 'listing_', group: 'listing' },
  { prefix: 'keyword_', group: 'keyword' },
  { prefix: 'review_', group: 'review' },
  { prefix: 'product_', group: 'research' },
  { prefix: 'competitor_', group: 'research' },
  { prefix: 'inventory_', group: 'analytics' },
  { prefix: 'knowledge_', group: 'memory' },
  { prefix: 'ppc_', group: 'ppc' },
  { prefix: 'opportunity_', group: 'research' },
  { prefix: 'sku_', group: 'analytics' },
  { prefix: 'spawn_', group: 'agent' },
  { prefix: 'ad_', group: 'ppc' },
];

/** Used to group repeat invokes from the same token/client within this window. */
const SESSION_GROUPING_WINDOW_MS = 15 * 60 * 1000;

/** In-process LRU for idempotency keys to dedupe rapid retries. */
const IDEMP_CACHE_MAX = 1024;
const IDEMP_CACHE_TTL_MS = 10 * 60 * 1000;

export interface McpInvokeContext {
  tenantId: string;
  userId: string;
  tokenId: string;
  scopes: string[];
  clientName?: string;
  ip?: string;
}

export interface ManifestPayload {
  name: string;
  version: string;
  protocolVersion: string;
  capabilities: { tools: { listChanged: boolean } };
  description: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: MCPToolDefinition['input_schema'];
    annotations?: Record<string, any>;
  }>;
  serverInfo: { name: string; version: string };
}

interface CachedInvocation {
  expiresAt: number;
  payload: any;
}

@Injectable()
export class McpServerService {
  private readonly logger = new Logger(McpServerService.name);
  private readonly idempCache = new Map<string, CachedInvocation>();

  constructor(
    private readonly registry: MCPRegistry,
    private readonly prisma: PrismaService,
    private readonly trace: TraceRecorderService,
    private readonly runs: AgentRunLeaseService,
  ) {}

  // ───────────────────────── Manifest / listing ─────────────────────────

  buildManifest(ctx: McpInvokeContext): ManifestPayload {
    const allowed = this.allowedTools(ctx.scopes);
    return {
      // Static name + version. The protocolVersion follows the MCP spec
      // string we currently implement; bump when we adopt a newer release.
      name: 'neptune-mcp-server',
      version: '1.0.0',
      protocolVersion: '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      description:
        'Neptune MCP server — invoke Neptune product, listing, image, and analytics tools from any MCP-capable client.',
      serverInfo: { name: 'neptune-mcp-server', version: '1.0.0' },
      tools: allowed.map((d) => ({
        name: d.name,
        description: d.description,
        inputSchema: d.input_schema,
        annotations: this.annotationsFor(d),
      })),
    };
  }

  listTools(ctx: McpInvokeContext) {
    const allowed = this.allowedTools(ctx.scopes);
    return allowed.map((d) => ({
      name: d.name,
      description: d.description,
      inputSchema: d.input_schema,
      group: this.groupFor(d.name),
      requiresApproval: d.requiresApproval ?? false,
      estimateCreditsHint: typeof d.estimateCredits === 'function' ? 'dynamic' : null,
      avgDurationSec: d.avgDurationSec ?? null,
    }));
  }

  private annotationsFor(d: MCPToolDefinition): Record<string, any> {
    // MCP "annotations" are advisory hints clients can surface in their UI.
    return {
      destructive: d.requiresApproval === true,
      idempotent: !!d.cache,
      group: this.groupFor(d.name),
      preferredTier: d.preferredTier ?? null,
    };
  }

  private groupFor(name: string): string {
    for (const { prefix, group } of TOOL_GROUP_PREFIX) {
      if (name.startsWith(prefix)) return group;
    }
    return 'general';
  }

  /**
   * Filter the registry's tools by what this PAT's scopes allow. We default
   * to permissive (any non-`mcp:invoke`-only scope set sees all tools) so
   * existing SDK integrations don't break — explicit deny via more granular
   * scopes is a future enhancement.
   */
  private allowedTools(scopes: string[]): MCPToolDefinition[] {
    const all = this.registry.list();
    if (scopes.includes('*')) return all;
    // The dedicated mcp:invoke scope grants the whole MCP surface.
    if (scopes.includes('mcp:invoke')) return all;
    // Fallback: filter by group prefix derived from coarse scope keys.
    const groups = new Set<string>();
    for (const s of scopes) {
      const [head] = s.split(':');
      if (head) groups.add(head);
    }
    if (groups.size === 0) return [];
    return all.filter((d) => groups.has(this.groupFor(d.name)));
  }

  // ───────────────────────── Invocation ─────────────────────────

  async invoke(ctx: McpInvokeContext, body: { tool: string; args: any; idempotencyKey?: string }) {
    const toolName = body?.tool;
    if (!toolName || typeof toolName !== 'string') {
      throw new BadRequestException('`tool` is required');
    }
    if (!this.registry.has(toolName)) {
      throw new NotFoundException(`unknown tool: ${toolName}`);
    }
    const allowed = this.allowedTools(ctx.scopes).some((d) => d.name === toolName);
    if (!allowed) {
      throw new NotFoundException(
        `tool ${toolName} is not exposed to this token's scopes`,
      );
    }

    // Idempotency: dedupe retried calls. Key is opaque from the caller;
    // we namespace it by token to prevent cross-token collisions.
    if (body.idempotencyKey) {
      const key = `${ctx.tokenId}:${toolName}:${body.idempotencyKey}`;
      const cached = this.idempCache.get(key);
      if (cached && cached.expiresAt > Date.now()) {
        return { ...cached.payload, idempotent: true };
      }
    }

    // Session row — coalesce within a short window per (token, client).
    const session = await this.upsertSession(ctx);

    // Open a synthetic AgentRunTrace so MCP traffic shows up in the existing
    // observability dashboards alongside in-app conversations. We pick a
    // stable per-session conversation id derived from the session row.
    const conversationId = session?.id ?? randomUUID();
    const runTraceId = await this.trace.openRun({
      tenantId: ctx.tenantId,
      conversationId,
      model: 'mcp-server',
    });

    const spanId = runTraceId
      ? await this.trace.recordToolStart({
          tenantId: ctx.tenantId,
          runTraceId,
          toolName,
          input: body.args ?? {},
        })
      : null;

    const startedAt = Date.now();

    // Build the MCPToolContext the tool expects. We deliberately omit
    // `emit` and `trackCreditUsage` — MCP server invocations bill via the
    // tool's own billing hooks, and streaming is handled separately via SSE.
    const mcpCtx: MCPToolContext = {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      conversationId,
    };

    try {
      const result = await this.executeTool(toolName, body.args ?? {}, mcpCtx);

      const durationMs = Date.now() - startedAt;
      if (spanId) {
        await this.trace.recordToolEnd({
          spanId,
          status: 'ok',
          output: result.output,
        });
      }
      if (runTraceId) {
        await this.trace.closeRun({ runTraceId, status: 'done' });
      }

      await this.bumpSessionCount(session?.id);

      const payload = {
        tool: toolName,
        output: result.output,
        artifacts: result.artifacts ?? [],
        creditsCharged: result.creditsCharged ?? 0,
        durationMs,
        sessionId: session?.id ?? null,
      };

      if (body.idempotencyKey) {
        this.cacheIdempotent(`${ctx.tokenId}:${toolName}:${body.idempotencyKey}`, payload);
      }
      return payload;
    } catch (err: any) {
      const durationMs = Date.now() - startedAt;
      const message = err?.message ?? String(err);
      if (spanId) {
        await this.trace.recordToolEnd({
          spanId,
          status: 'error',
          errorMessage: message,
        });
      }
      if (runTraceId) {
        await this.trace.closeRun({
          runTraceId,
          status: 'failed',
          errorReason: message.slice(0, 500),
        });
      }
      this.logger.warn(
        `MCP invoke failed tool=${toolName} tenant=${ctx.tenantId} dur=${durationMs}ms: ${message}`,
      );
      throw err;
    }
  }

  /** External MCP Agent tools have no interactive parent turn. Give them an
   * actual, hidden conversation and the same durable lease instead of dropping
   * the inherited checks or treating a synthetic session ID as a conversation. */
  private async executeTool(toolName: string, args: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const tool = this.registry.get(toolName);
    if (!['spawn_subagent', 'multi_agent_panel'].includes(toolName)) return tool.execute(args, ctx);
    const conversation = await this.prisma.conversation.create({ data: {
      tenantId: ctx.tenantId, userId: ctx.userId, title: `MCP: ${toolName}`, archived: true,
    } });
    const handle = await this.runs.acquire({ tenantId: ctx.tenantId, userId: ctx.userId, conversationId: conversation.id });
    const controller = new AbortController();
    let pendingRenewal: Promise<void> | undefined;
    const check = async () => {
      controller.signal.throwIfAborted();
      await this.runs.withFence(handle, async () => {});
      controller.signal.throwIfAborted();
    };
    const timer = setInterval(() => {
      if (pendingRenewal || controller.signal.aborted) return;
      pendingRenewal = this.runs.renew(handle).catch(() => {
        controller.abort(new Error('agent_run_state_unavailable'));
      }).finally(() => { pendingRenewal = undefined; });
    }, AGENT_RUN_HEARTBEAT_MS);
    timer.unref();
    const finish = async (status: 'succeeded' | 'failed') => {
      clearInterval(timer);
      if (pendingRenewal) await pendingRenewal;
      if (status === 'succeeded') controller.signal.throwIfAborted();
      await this.runs.finish(handle, status);
    };
    try {
      await check();
      const result = await tool.execute(args, { ...ctx, conversationId: conversation.id,
        agentRunId: handle.agentRunId, assertRunActive: check, signal: controller.signal });
      await check();
      await finish('succeeded');
      return result;
    } catch (error) {
      controller.abort(error);
      await finish('failed').catch(() => {});
      throw error;
    } finally { clearInterval(timer); }
  }

  // ───────────────────────── Sessions ─────────────────────────

  /**
   * Return the most recent session row for this token + client, or create a
   * new one if the previous activity is older than the grouping window. We
   * group so a long-running Claude Desktop window doesn't spawn a row per
   * tool call — that would overwhelm the UI.
   */
  private async upsertSession(ctx: McpInvokeContext) {
    try {
      const cutoff = new Date(Date.now() - SESSION_GROUPING_WINDOW_MS);
      const existing = await this.prisma.mcpServerSession.findFirst({
        where: {
          tenantId: ctx.tenantId,
          tokenId: ctx.tokenId,
          clientName: ctx.clientName ?? null,
          startedAt: { gt: cutoff },
          endedAt: null,
        },
        orderBy: { startedAt: 'desc' },
      });
      if (existing) return existing;
      return await this.prisma.mcpServerSession.create({
        data: {
          tenantId: ctx.tenantId,
          tokenId: ctx.tokenId,
          clientName: ctx.clientName ?? null,
          ip: ctx.ip ?? null,
          callCount: 0,
        },
      });
    } catch (err: any) {
      this.logger.warn(`upsertSession failed: ${err?.message ?? err}`);
      return null;
    }
  }

  private async bumpSessionCount(sessionId?: string | null) {
    if (!sessionId) return;
    try {
      await this.prisma.mcpServerSession.update({
        where: { id: sessionId },
        data: { callCount: { increment: 1 } },
      });
    } catch (err: any) {
      this.logger.debug(`bumpSessionCount skipped: ${err?.message ?? err}`);
    }
  }

  async recentSessions(tenantId: string, limit = 25) {
    const rows = await this.prisma.mcpServerSession.findMany({
      where: { tenantId },
      orderBy: { startedAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map((r) => ({
      id: r.id,
      tokenId: r.tokenId,
      clientName: r.clientName,
      ip: r.ip,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      callCount: r.callCount,
    }));
  }

  // ───────────────────────── Internals ─────────────────────────

  private cacheIdempotent(key: string, payload: any) {
    if (this.idempCache.size >= IDEMP_CACHE_MAX) {
      // Drop the oldest 25% — cheap LRU approximation.
      const dropCount = Math.floor(IDEMP_CACHE_MAX / 4);
      let dropped = 0;
      for (const k of this.idempCache.keys()) {
        if (dropped >= dropCount) break;
        this.idempCache.delete(k);
        dropped++;
      }
    }
    this.idempCache.set(key, {
      expiresAt: Date.now() + IDEMP_CACHE_TTL_MS,
      payload,
    });
  }
}
