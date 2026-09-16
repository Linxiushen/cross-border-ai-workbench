import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import type { McpServerConnection } from '@prisma/client';
import { CreateMcpServerDto, UpdateMcpServerDto } from './dto/mcp-client.dto';
import { assertPublicHttpUrl, callRemoteTool, connectAndListTools, McpCallResult, RemoteMcpTool } from './mcp-protocol';

/**
 * McpClientService —— 让租户登记**外部 MCP server**，我们去连它(streamable-HTTP)、
 * 缓存它的工具清单、并在 Agent 调用时代理 tools/call。
 *
 * 安全：URL 做 SSRF 校验(只允许公网 http(s))；authHeader 原样作为 Authorization 头(同 custom-mcp 口径)。
 * 性能：工具清单**缓存在 DB**(connect/test 时刷新)，DynamicTools 每轮读缓存而非联网 list。
 */
@Injectable()
export class McpClientService {
  private readonly logger = new Logger(McpClientService.name);
  /** 平台内置 MCP（env 配置，如 SellerSprite）工具清单的内存缓存 —— 避免每轮对话都联网 list。 */
  private builtinCache: { tools: RemoteMcpTool[]; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  // ─────────────────────── 平台内置 MCP（env 驱动，对所有租户开放）───────────────────────

  /** 当前内置 MCP 数据源。现指向 SELLERSPRITE_MCP_URL（卖家精灵）。未配置则返回 null。 */
  async builtinTools(): Promise<{ prefix: string; label: string; tools: RemoteMcpTool[] } | null> {
    const url = process.env.SELLERSPRITE_MCP_URL?.trim();
    if (!url) return null;
    return { prefix: 'ss', label: 'SellerSprite 卖家精灵', tools: await this.builtinList(url) };
  }

  /** Agent 调用内置 MCP 工具（URL 来自 env）。 */
  async callBuiltinTool(remoteToolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const url = process.env.SELLERSPRITE_MCP_URL?.trim();
    if (!url) throw new Error('内置 MCP（SELLERSPRITE_MCP_URL）未配置');
    return callRemoteTool(url, null, remoteToolName, args ?? {});
  }

  /** 连内置 MCP 拉清单（10 分钟内存缓存）；过滤掉 key 失效/过期时返回的占位工具。 */
  private async builtinList(url: string): Promise<RemoteMcpTool[]> {
    const TTL = 10 * 60 * 1000;
    if (this.builtinCache && Date.now() - this.builtinCache.at < TTL) return this.builtinCache.tools;
    try {
      const { tools } = await connectAndListTools(url);
      // key 过期/无效时 SellerSprite 只返回一个占位工具(如 secret_expired)，过滤掉,避免污染对话工具集。
      const real = tools.filter((t) => t?.name && !/secret_expired|expired|invalid|unauthor|过期|未授权|无效/i.test(t.name));
      if (real.length < tools.length) this.logger.warn(`builtin MCP: 过滤掉 ${tools.length - real.length} 个占位工具(密钥可能已过期)`);
      this.builtinCache = { tools: real, at: Date.now() };
      return real;
    } catch (e: any) {
      this.logger.warn(`builtin MCP connect failed: ${e?.message ?? e}`);
      this.builtinCache = { tools: [], at: Date.now() }; // 缓存空,避免每轮重试拖慢对话
      return [];
    }
  }

  async list(tenantId: string) {
    const rows = await this.prisma.mcpServerConnection.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toPublic);
  }

  async get(tenantId: string, id: string) {
    return toPublic(await this.require(tenantId, id));
  }

  async create(tenantId: string, userId: string, dto: CreateMcpServerDto) {
    assertPublicHttpUrl(dto.url);
    const transport = dto.transport === 'sse' ? 'sse' : 'streamable_http';
    const existing = await this.prisma.mcpServerConnection.findUnique({
      where: { tenantId_name: { tenantId, name: dto.name } },
    });
    if (existing) throw new BadRequestException(`已存在同名 MCP 连接 "${dto.name}"`);

    const row = await this.prisma.mcpServerConnection.create({
      data: {
        tenantId,
        name: dto.name,
        url: dto.url,
        transport,
        authHeader: dto.authHeader ?? null,
        enabled: dto.enabled ?? true,
        status: 'unknown',
        createdBy: userId,
      },
    });
    // 创建后立即尝试连一次，把工具清单缓存上（失败不阻断创建，记 error）。
    await this.refresh(tenantId, row.id).catch(() => {});
    return toPublic(await this.require(tenantId, row.id));
  }

  async update(tenantId: string, id: string, dto: UpdateMcpServerDto) {
    await this.require(tenantId, id);
    if (dto.url) assertPublicHttpUrl(dto.url);
    const updated = await this.prisma.mcpServerConnection.update({
      where: { id },
      data: {
        name: dto.name ?? undefined,
        url: dto.url ?? undefined,
        transport: dto.transport ? (dto.transport === 'sse' ? 'sse' : 'streamable_http') : undefined,
        authHeader: dto.authHeader === undefined ? undefined : dto.authHeader || null,
        enabled: dto.enabled ?? undefined,
      },
    });
    return toPublic(updated);
  }

  async remove(tenantId: string, id: string) {
    await this.require(tenantId, id);
    await this.prisma.mcpServerConnection.delete({ where: { id } });
    return { deleted: true };
  }

  /** 连远端、拉工具清单、写回缓存 + 状态。test 按钮和创建后都走它。 */
  async refresh(tenantId: string, id: string) {
    const conn = await this.require(tenantId, id);
    try {
      const { serverInfo, tools } = await connectAndListTools(conn.url, conn.authHeader);
      const slim: RemoteMcpTool[] = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
      await this.prisma.mcpServerConnection.update({
        where: { id },
        data: {
          status: 'connected',
          lastError: null,
          tools: slim as any,
          toolCount: slim.length,
          serverInfo: serverInfo as any,
          lastConnectedAt: new Date(),
        },
      });
      this.logger.log(`mcp-client refresh tenant=${tenantId} name=${conn.name} tools=${slim.length}`);
      return { ok: true, toolCount: slim.length, serverInfo, tools: slim };
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 400);
      await this.prisma.mcpServerConnection.update({ where: { id }, data: { status: 'error', lastError: msg } });
      this.logger.warn(`mcp-client refresh FAILED tenant=${tenantId} name=${conn.name}: ${msg}`);
      return { ok: false, error: msg, toolCount: 0, tools: [] as RemoteMcpTool[] };
    }
  }

  /** DynamicTools 用：取该租户所有 enabled 且有缓存工具的连接。 */
  async enabledConnections(tenantId: string): Promise<
    Array<{ id: string; name: string; tools: RemoteMcpTool[] }>
  > {
    const rows = await this.prisma.mcpServerConnection.findMany({
      where: { tenantId, enabled: true },
      select: { id: true, name: true, tools: true },
      take: 50,
    });
    return rows.map((r) => ({ id: r.id, name: r.name, tools: (Array.isArray(r.tools) ? (r.tools as any) : []) as RemoteMcpTool[] }));
  }

  /** Agent 调用：代理 tools/call 到远端 MCP server。 */
  async callTool(tenantId: string, connectionId: string, remoteToolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const conn = await this.require(tenantId, connectionId);
    if (!conn.enabled) throw new ForbiddenException('该 MCP 连接已禁用');
    return callRemoteTool(conn.url, conn.authHeader, remoteToolName, args ?? {});
  }

  private async require(tenantId: string, id: string): Promise<McpServerConnection> {
    const row = await this.prisma.mcpServerConnection.findUnique({ where: { id } });
    if (!row || row.tenantId !== tenantId) throw new NotFoundException('MCP 连接不存在');
    return row;
  }
}

function toPublic(row: McpServerConnection) {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    transport: row.transport,
    hasAuthHeader: !!row.authHeader,
    enabled: row.enabled,
    status: row.status,
    lastError: row.lastError,
    toolCount: row.toolCount,
    tools: row.tools,
    serverInfo: row.serverInfo,
    lastConnectedAt: row.lastConnectedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
