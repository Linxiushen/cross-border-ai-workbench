import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { McpServerConnection } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';
import { CreateMcpServerDto, UpdateMcpServerDto } from './dto/mcp-client.dto';
import { assertPublicHttpUrl, callRemoteTool, connectAndListTools, McpCallResult, McpClientError, parseRemoteTool, RemoteMcpTool } from './mcp-protocol';
import { validateToolArguments } from './tool-arguments';

const CREDENTIAL_PREFIX = 'mcp:v1:';
const SAFE_ERROR_PREFIX = 'mcp-safe:v1:';
const EMPTY_CACHE = { tools: Prisma.DbNull, serverInfo: Prisma.DbNull, toolCount: 0, lastConnectedAt: null };

/** Real MCP discovery/calls, scoped to a tenant. Metadata is a cache, never a connection claim. */
@Injectable()
export class McpClientService {
  private readonly logger = new Logger(McpClientService.name);
  private builtinCache: { url: string; tools: RemoteMcpTool[]; at: number } | null = null;
  constructor(private readonly prisma: PrismaService, private readonly http: GatewayHttpService, private readonly secrets: GatewaySecretsService) {}

  async builtinTools(): Promise<{ prefix: string; label: string; tools: RemoteMcpTool[] } | null> {
    const url = process.env.SELLERSPRITE_MCP_URL?.trim();
    if (!url) return null;
    return { prefix: 'ss', label: 'SellerSprite 卖家精灵', tools: await this.builtinList(url) };
  }

  async callBuiltinTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    const url = process.env.SELLERSPRITE_MCP_URL?.trim();
    if (!url) throw new BadRequestException('内置 MCP 未配置');
    const tool = (await this.builtinList(url)).find((entry) => entry.name === name);
    if (!tool) throw new BadRequestException('内置 MCP 工具未发现或不可用');
    validateToolArguments(tool, args);
    return callRemoteTool(url, null, name, args, { http: this.http, signal });
  }

  private async builtinList(url: string): Promise<RemoteMcpTool[]> {
    if (this.builtinCache?.url === url && Date.now() - this.builtinCache.at < 10 * 60 * 1000) return this.builtinCache.tools;
    try {
      const { tools } = await connectAndListTools(url, null, { http: this.http });
      const real = tools.filter((tool) => !/secret_expired|expired|invalid|unauthor|过期|未授权|无效/i.test(tool.name));
      this.builtinCache = { url, tools: real, at: Date.now() }; return real;
    } catch {
      this.logger.warn('Builtin MCP discovery failed; no tools are advertised');
      this.builtinCache = { url, tools: [], at: Date.now() }; return [];
    }
  }

  async list(tenantId: string) {
    const rows = await this.prisma.mcpServerConnection.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map(toPublic);
  }
  async get(tenantId: string, id: string) { return toPublic(await this.require(tenantId, id)); }
  async tools(tenantId: string, id: string) { const conn = await this.require(tenantId, id); return { tools: activeTools(conn), status: toPublic(conn).status }; }

  async create(tenantId: string, userId: string, dto: CreateMcpServerDto) {
    await this.requireManager(tenantId, userId);
    this.validateConfig(dto);
    const name = cleanName(dto.name);
    await this.ensureNameAvailable(tenantId, name);
    const row = await this.prisma.mcpServerConnection.create({ data: {
      tenantId, name, url: dto.url, transport: 'streamable_http', authHeader: this.encryptCredential(dto.authHeader),
      enabled: dto.enabled ?? true, status: 'unknown', createdBy: userId,
    } }).catch(friendlyUniqueError);
    if (row.enabled) await this.refresh(tenantId, row.id);
    return toPublic(await this.require(tenantId, row.id));
  }

  async update(tenantId: string, id: string, userId: string, dto: UpdateMcpServerDto) {
    await this.requireManager(tenantId, userId);
    await this.require(tenantId, id); this.validateConfig(dto);
    const name = dto.name === undefined ? undefined : cleanName(dto.name);
    if (name) await this.ensureNameAvailable(tenantId, name, id);
    // Invalidate on every edit. A name-only edit can also race with an in-flight probe.
    const row = await this.prisma.mcpServerConnection.update({ where: { id }, data: {
      ...(name !== undefined ? { name } : {}), ...(dto.url !== undefined ? { url: dto.url } : {}),
      ...(dto.transport !== undefined ? { transport: 'streamable_http' } : {}),
      ...(dto.authHeader !== undefined ? { authHeader: this.encryptCredential(dto.authHeader) } : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}), ...EMPTY_CACHE, status: 'unknown', lastError: null,
    } }).catch(friendlyUniqueError);
    return toPublic(row);
  }
  async remove(tenantId: string, id: string, userId: string) {
    await this.requireManager(tenantId, userId); await this.require(tenantId, id);
    await this.prisma.mcpServerConnection.delete({ where: { id } }); return { deleted: true };
  }

  async refresh(tenantId: string, id: string) {
    const conn = await this.require(tenantId, id);
    if (!conn.enabled) throw new BadRequestException('请先启用该 MCP 连接');
    try {
      this.validateConfig(conn);
      const result = await connectAndListTools(conn.url, this.decryptCredential(conn.authHeader), { http: this.http });
      const updated = await this.prisma.mcpServerConnection.updateMany({ where: this.snapshot(conn), data: {
        status: 'connected', lastError: null, tools: result.tools as any, toolCount: result.tools.length,
        serverInfo: result.serverInfo as any, lastConnectedAt: new Date(),
      } });
      if (!updated.count) return { ok: false, error: '连接配置已更改，请重新测试', tools: [], toolCount: 0 };
      return { ok: true, tools: result.tools, toolCount: result.tools.length, serverInfo: result.serverInfo };
    } catch (error) {
      const message = safeError(error);
      await this.prisma.mcpServerConnection.updateMany({ where: this.snapshot(conn), data: { ...EMPTY_CACHE, status: 'error', lastError: SAFE_ERROR_PREFIX + message } });
      return { ok: false, error: message, toolCount: 0, tools: [] as RemoteMcpTool[] };
    }
  }

  async enabledConnections(tenantId: string): Promise<Array<{ id: string; name: string; revision: string; tools: RemoteMcpTool[] }>> {
    const rows = await this.prisma.mcpServerConnection.findMany({ where: { tenantId, enabled: true, status: 'connected' }, take: 50 });
    return rows.filter((row) => !row.authHeader || row.authHeader.startsWith(CREDENTIAL_PREFIX))
      .map((row) => ({ id: row.id, name: row.name, revision: configurationRevision(row), tools: activeTools(row) })).filter((row) => row.tools.length > 0);
  }

  /** Agent runtime owns approval before reaching this method. No public REST execution shortcut. */
  async callTool(tenantId: string, id: string, name: string, args: Record<string, unknown>, signal?: AbortSignal, expectedRevision?: string): Promise<McpCallResult> {
    const conn = await this.require(tenantId, id);
    if (expectedRevision !== undefined && configurationRevision(conn) !== expectedRevision) throw new BadRequestException('MCP 配置在本轮准备或审批后已变更，请重新发起任务');
    if (!conn.enabled || conn.status !== 'connected') throw new ForbiddenException('MCP 连接未启用或尚未成功测试');
    const tool = activeTools(conn).find((entry) => entry.name === name);
    if (!tool) throw new BadRequestException('MCP 工具不在当前已验证清单中，请刷新连接');
    validateToolArguments(tool, args);
    try { return await callRemoteTool(conn.url, this.decryptCredential(conn.authHeader), name, args, { http: this.http, signal }); }
    catch (error) {
      if (!signal?.aborted) await this.prisma.mcpServerConnection.updateMany({ where: this.snapshot(conn), data: { ...EMPTY_CACHE, status: 'error', lastError: SAFE_ERROR_PREFIX + safeError(error) } });
      throw error;
    }
  }

  private snapshot(conn: McpServerConnection) { return { id: conn.id, tenantId: conn.tenantId, updatedAt: conn.updatedAt, enabled: conn.enabled,
    name: conn.name, url: conn.url, transport: conn.transport, authHeader: conn.authHeader }; }
  private validateConfig(dto: { url?: string; transport?: string | null; enabled?: boolean }) {
    if (dto.enabled !== undefined && typeof dto.enabled !== 'boolean') throw new BadRequestException('enabled 必须是布尔值');
    if (dto.transport && dto.transport !== 'streamable_http') throw new BadRequestException('仅支持 MCP Streamable HTTP；旧版 SSE 双通道不受支持');
    if (dto.url !== undefined) { try { assertPublicHttpUrl(dto.url); } catch (error) { throw new BadRequestException(safeError(error)); } }
  }
  private encryptCredential(raw?: string | null): string | null {
    if (!raw?.trim()) return null;
    if (!/^[\x20-\x7e]{1,2000}$/.test(raw)) throw new BadRequestException('Authorization 必须是单行 ASCII 文本');
    return CREDENTIAL_PREFIX + this.secrets.encrypt(raw.trim());
  }
  private decryptCredential(stored: string | null): string | null {
    if (!stored) return null;
    if (!stored.startsWith(CREDENTIAL_PREFIX)) throw new McpClientError('历史凭据未加密，请管理员重新保存 Authorization 后测试');
    try { return this.secrets.decrypt(stored.slice(CREDENTIAL_PREFIX.length)); }
    catch { throw new McpClientError('MCP 凭据无法解密，请检查主密钥或重新保存凭据'); }
  }
  private async ensureNameAvailable(tenantId: string, name: string, id?: string) {
    const row = await this.prisma.mcpServerConnection.findUnique({ where: { tenantId_name: { tenantId, name } } });
    if (row && row.id !== id) throw new BadRequestException('已存在同名 MCP 连接');
  }
  private async requireManager(tenantId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { role: true } });
    if (!membership || !['owner', 'admin'].includes(membership.role)) throw new ForbiddenException('仅工作区管理员可管理 MCP 连接');
  }
  private async require(tenantId: string, id: string): Promise<McpServerConnection> {
    const row = await this.prisma.mcpServerConnection.findUnique({ where: { id } });
    if (!row || row.tenantId !== tenantId) throw new NotFoundException('MCP 连接不存在');
    return row;
  }
}

function cleanName(raw: string): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 60 || /[\x00-\x1f\x7f]/.test(raw)) throw new BadRequestException('连接名称应为 1–60 个可见字符');
  return raw.trim();
}
function safeError(error: unknown): string { return error instanceof McpClientError ? error.message.slice(0, 300) : 'MCP 连接失败，请检查配置后重新测试'; }
function activeTools(row: McpServerConnection): RemoteMcpTool[] {
  if (!row.enabled || row.status !== 'connected' || row.transport !== 'streamable_http' || (row.authHeader && !row.authHeader.startsWith(CREDENTIAL_PREFIX)) || !Array.isArray(row.tools) || row.tools.length > 200) return [];
  try { assertPublicHttpUrl(row.url); return row.tools.map(parseRemoteTool); } catch { return []; }
}
function toPublic(row: McpServerConnection) {
  const legacy = !!row.authHeader && !row.authHeader.startsWith(CREDENTIAL_PREFIX);
  let validConfig = row.transport === 'streamable_http';
  try { assertPublicHttpUrl(row.url); } catch { validConfig = false; }
  const tools = activeTools(row);
  return { id: row.id, name: row.name, url: publicUrl(row.url), transport: row.transport, hasAuthHeader: !!row.authHeader,
    credentialState: legacy ? 'requires_resave' : row.authHeader ? 'encrypted' : 'none', enabled: row.enabled,
    status: legacy || !validConfig ? 'needs_configuration' : row.status, lastError: legacy ? '请管理员重新保存 Authorization 后测试' : !validConfig ? '连接地址或传输配置需要管理员更新'
      : row.lastError?.startsWith(SAFE_ERROR_PREFIX) ? row.lastError.slice(SAFE_ERROR_PREFIX.length) : row.lastError ? '历史连接测试失败，请重新测试以获取最新状态' : null,
    tools, toolCount: tools.length, serverInfo: row.status === 'connected' && !legacy && validConfig ? row.serverInfo : null,
    lastConnectedAt: row.lastConnectedAt, createdAt: row.createdAt, updatedAt: row.updatedAt };
}
function publicUrl(raw: string): string {
  try { const url = new URL(raw); url.username = ''; url.password = ''; url.search = ''; url.hash = ''; return url.toString(); }
  catch { return ''; }
}
function configurationRevision(row: McpServerConnection): string {
  return createHash('sha256').update(JSON.stringify([row.id, row.tenantId, row.url, row.transport, row.name, row.authHeader, row.enabled, row.updatedAt.toISOString(), row.tools])).digest('hex');
}
function friendlyUniqueError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') throw new BadRequestException('已存在同名 MCP 连接');
  throw error;
}
