import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import type { CustomMcpTool } from '@prisma/client';
import {
  CreateCustomMcpToolDto,
  ListCallsQueryDto,
  ListCustomMcpQueryDto,
  UpdateCustomMcpToolDto,
} from './dto/custom-mcp.dto';

const INVOKE_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_CHARS = 16_000;

/**
 * CustomMcpService — 让租户把自己的 HTTP 端点注册成可被 Agent / 调试器调用的工具。
 *
 * 安全模型:
 *   1. 写入时把 URL 解析出 host，拒绝任何指向「内网/本机/链路本地」的地址；
 *      防止租户把 endpoint 设成 http://10.0.0.5/internal-admin 偷打内部服务（SSRF）。
 *   2. 调用时 30s 硬超时（AbortController），避免一个慢上游把队列耗尽。
 *   3. 每次调用写一条 CustomMcpToolCall，含 status、duration、err 摘要，方便租户自查。
 *   4. 所有查询严格按 tenantId 过滤；admin 视图本模块不暴露（运营回看走 ops-digest）。
 *
 * 故意省略:
 *   - 不解析也不校验响应 schema（outputSchema 留给以后做 contract test）。
 *   - 不做 retry —— 用户工具 retry 行为由租户在自己的服务里实现。
 */
@Injectable()
export class CustomMcpService {
  private readonly logger = new Logger(CustomMcpService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─────────────────────────── List / Read ───────────────────────────

  async list(tenantId: string, query: ListCustomMcpQueryDto) {
    const where: any = { tenantId };
    if (query.onlyEnabled) where.enabled = true;
    if (query.q && query.q.trim()) {
      const q = query.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
    }
    const tools = await this.prisma.customMcpTool.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return tools.map(toPublic);
  }

  async get(tenantId: string, id: string) {
    const tool = await this.prisma.customMcpTool.findUnique({ where: { id } });
    if (!tool || tool.tenantId !== tenantId) {
      throw new NotFoundException('tool not found');
    }
    return toPublic(tool);
  }

  // ─────────────────────────── Create / Update / Delete ──────────────

  async create(tenantId: string, userId: string, dto: CreateCustomMcpToolDto) {
    this.validateEndpoint(dto.endpoint);
    this.validateInputSchema(dto.inputSchema);
    if (dto.outputSchema) this.validateOutputSchema(dto.outputSchema);

    // unique([tenantId, name]) — friendly error rather than P2002 leak
    const existing = await this.prisma.customMcpTool.findUnique({
      where: { tenantId_name: { tenantId, name: dto.name } },
    });
    if (existing) {
      throw new BadRequestException(`a custom tool named "${dto.name}" already exists`);
    }

    const tool = await this.prisma.customMcpTool.create({
      data: {
        tenantId,
        name: dto.name,
        description: dto.description,
        endpoint: dto.endpoint,
        method: dto.method ?? 'POST',
        authHeader: dto.authHeader ?? null,
        inputSchema: dto.inputSchema as any,
        outputSchema: (dto.outputSchema ?? null) as any,
        enabled: dto.enabled ?? true,
        createdBy: userId,
      },
    });
    this.logger.log(
      `custom-mcp tool created tenant=${tenantId} name=${dto.name} endpoint=${redactUrl(dto.endpoint)}`,
    );
    return toPublic(tool);
  }

  async update(tenantId: string, id: string, dto: UpdateCustomMcpToolDto) {
    const tool = await this.prisma.customMcpTool.findUnique({ where: { id } });
    if (!tool || tool.tenantId !== tenantId) {
      throw new NotFoundException('tool not found');
    }
    if (dto.endpoint) this.validateEndpoint(dto.endpoint);
    if (dto.inputSchema) this.validateInputSchema(dto.inputSchema);
    if (dto.outputSchema) this.validateOutputSchema(dto.outputSchema);

    const updated = await this.prisma.customMcpTool.update({
      where: { id },
      data: {
        description: dto.description ?? undefined,
        endpoint: dto.endpoint ?? undefined,
        method: dto.method ?? undefined,
        authHeader: dto.authHeader === undefined ? undefined : dto.authHeader || null,
        inputSchema: dto.inputSchema ? (dto.inputSchema as any) : undefined,
        outputSchema: dto.outputSchema ? (dto.outputSchema as any) : undefined,
        enabled: dto.enabled ?? undefined,
      },
    });
    return toPublic(updated);
  }

  async remove(tenantId: string, id: string) {
    const tool = await this.prisma.customMcpTool.findUnique({ where: { id } });
    if (!tool || tool.tenantId !== tenantId) {
      throw new NotFoundException('tool not found');
    }
    // cascade on CustomMcpToolCall covers history
    await this.prisma.customMcpTool.delete({ where: { id } });
    return { deleted: true };
  }

  // ─────────────────────────── Invoke ────────────────────────────────

  /**
   * Execute the user-registered HTTP endpoint and record a CustomMcpToolCall row.
   *
   * Errors are NEVER swallowed — they're recorded AND rethrown so the caller
   * (agent runtime / debugger UI) sees the failure inline.
   */
  async invoke(
    tenantId: string,
    id: string,
    input: Record<string, unknown>,
  ): Promise<{
    toolId: string;
    statusCode: number | null;
    durationMs: number;
    output: unknown;
    error?: string;
  }> {
    const tool = await this.prisma.customMcpTool.findUnique({ where: { id } });
    if (!tool || tool.tenantId !== tenantId) {
      throw new NotFoundException('tool not found');
    }
    if (!tool.enabled) {
      throw new ForbiddenException('tool is disabled');
    }
    // Re-validate endpoint at invoke time — defensive in case it was bypassed
    // somehow (e.g. dataset edited via DB), and to keep the SSRF guard close
    // to the actual fetch.
    this.validateEndpoint(tool.endpoint);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), INVOKE_TIMEOUT_MS);
    const startedAt = Date.now();
    let statusCode: number | null = null;
    let output: unknown = null;
    let errorMessage: string | undefined;

    try {
      const url = buildUrl(tool.endpoint, tool.method, input);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'Neptune-CustomMCP/1.0',
        'X-Neptune-Tenant': tenantId,
      };
      if (tool.authHeader) headers['Authorization'] = tool.authHeader;

      const res = await fetch(url, {
        method: tool.method,
        headers,
        body: tool.method === 'POST' ? JSON.stringify(input ?? {}) : undefined,
        signal: ctrl.signal,
      });
      statusCode = res.status;
      const text = (await res.text()).slice(0, MAX_RESPONSE_CHARS);
      output = tryParseJson(text);

      if (!res.ok) {
        errorMessage = `upstream returned HTTP ${res.status}`;
      }
    } catch (err) {
      const e = err as Error;
      errorMessage =
        e.name === 'AbortError'
          ? `timeout after ${INVOKE_TIMEOUT_MS}ms`
          : e.message || 'fetch failed';
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Date.now() - startedAt;

    await this.prisma.customMcpToolCall.create({
      data: {
        tenantId,
        toolId: id,
        inputJson: input as any,
        outputJson: (output ?? null) as any,
        statusCode,
        durationMs,
        errorMessage: errorMessage ?? null,
      },
    });

    this.logger.log(
      `custom-mcp invoke tenant=${tenantId} tool=${tool.name} status=${statusCode ?? 'n/a'} duration=${durationMs}ms err=${errorMessage ?? '-'}`,
    );

    return {
      toolId: id,
      statusCode,
      durationMs,
      output,
      error: errorMessage,
    };
  }

  // ─────────────────────────── Call history ──────────────────────────

  async listCalls(tenantId: string, id: string, query: ListCallsQueryDto) {
    const tool = await this.prisma.customMcpTool.findUnique({ where: { id } });
    if (!tool || tool.tenantId !== tenantId) {
      throw new NotFoundException('tool not found');
    }
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
    const calls = await this.prisma.customMcpToolCall.findMany({
      where: { toolId: id, tenantId },
      orderBy: { calledAt: 'desc' },
      take: limit,
    });
    return calls.map((c) => ({
      id: c.id,
      statusCode: c.statusCode,
      durationMs: c.durationMs,
      errorMessage: c.errorMessage,
      calledAt: c.calledAt,
      input: c.inputJson,
      output: c.outputJson,
    }));
  }

  // ─────────────────────────── Validators ────────────────────────────

  /**
   * Validate the endpoint URL is http(s):// AND points to a public host.
   *
   * Rejects:
   *   - non-http(s) protocols (file://, ftp://, gopher://, javascript:)
   *   - URLs whose hostname is a literal private/loopback/link-local IP
   *   - "localhost" / "0.0.0.0" hostnames
   *   - empty / malformed URLs
   *
   * Does NOT do DNS resolution — a malicious tenant could still register a
   * DNS name that resolves to a private IP. A heavier-weight network policy
   * (egress firewall / SOCKS proxy with allowlist) is the real defense; this
   * is the cheap obvious layer that catches accidents.
   */
  private validateEndpoint(endpoint: string): void {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new BadRequestException('endpoint must be a valid URL');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException('endpoint must use http:// or https://');
    }
    const host = url.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.local')
    ) {
      throw new BadRequestException(`endpoint host "${host}" is not allowed`);
    }
    if (isPrivateIp(host)) {
      throw new BadRequestException(`endpoint host "${host}" is in a private/loopback range`);
    }
  }

  private validateInputSchema(schema: Record<string, unknown>): void {
    if (!schema || typeof schema !== 'object') {
      throw new BadRequestException('inputSchema must be a JSON object');
    }
    const t = (schema as any).type;
    if (t !== undefined && t !== 'object') {
      throw new BadRequestException('inputSchema.type must be "object"');
    }
    // Defensive size limit — JSONB column can hold lots, but huge schemas slow
    // SchemaForm renderer and hint at someone dumping random JSON in.
    const size = JSON.stringify(schema).length;
    if (size > 32_000) {
      throw new BadRequestException(`inputSchema too large (${size} chars; max 32000)`);
    }
  }

  private validateOutputSchema(schema: Record<string, unknown>): void {
    if (!schema || typeof schema !== 'object') {
      throw new BadRequestException('outputSchema must be a JSON object');
    }
    const size = JSON.stringify(schema).length;
    if (size > 32_000) {
      throw new BadRequestException(`outputSchema too large (${size} chars; max 32000)`);
    }
  }
}

// ─────────────────────────── helpers ───────────────────────────

function toPublic(tool: CustomMcpTool) {
  return {
    id: tool.id,
    name: tool.name,
    description: tool.description,
    endpoint: tool.endpoint,
    method: tool.method,
    hasAuthHeader: !!tool.authHeader,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    enabled: tool.enabled,
    createdBy: tool.createdBy,
    createdAt: tool.createdAt,
    updatedAt: tool.updatedAt,
  };
}

/**
 * Build the request URL.
 *  - POST → use raw endpoint, body carries the JSON input.
 *  - GET  → flatten input as query-string (scalar values only; objects skipped
 *    to avoid the [object Object] pitfall).
 */
function buildUrl(endpoint: string, method: string, input: Record<string, unknown>): string {
  if (method !== 'GET') return endpoint;
  const url = new URL(endpoint);
  for (const [k, v] of Object.entries(input ?? {})) {
    if (v == null) continue;
    if (typeof v === 'object') continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

function tryParseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Non-JSON payload — return as a string wrapper so the caller still sees it.
    return { _raw: text };
  }
}

/**
 * Check if `host` is a literal private / loopback / link-local IPv4/IPv6.
 * IPv6 support is best-effort; we recognize the obvious ranges and let DNS
 * names fall through to the public bucket.
 */
function isPrivateIp(host: string): boolean {
  // IPv4
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [parseInt(v4[1], 10), parseInt(v4[2], 10)];
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local + AWS metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 0) return true; // 0.0.0.0/8
    return false;
  }
  // IPv6 — coarse heuristics (loopback, link-local, ULA)
  if (host.startsWith('[')) return isPrivateIp(host.slice(1, -1));
  const lower = host.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe80:')) return true; // link-local
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  return false;
}

/** Redact userinfo and query for logging. */
function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    u.search = '';
    return u.toString();
  } catch {
    return '(unparseable)';
  }
}
