import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import type { CustomMcpTool } from '@prisma/client';
import { createHash } from 'node:crypto';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';
import { assertPublicHttpUrl } from '../mcp-client/mcp-protocol';
import { validateToolArguments } from '../mcp-client/tool-arguments';
import {
  CreateCustomMcpToolDto,
  ListCallsQueryDto,
  ListCustomMcpQueryDto,
  UpdateCustomMcpToolDto,
} from './dto/custom-mcp.dto';

const INVOKE_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const CREDENTIAL_PREFIX = 'http:v1:';

/** Tenant HTTP tool adapter, distinct from the real MCP protocol client.
 * Uses vetted/pinned DNS, no redirects, encrypted credentials and bounded cancellable IO.
 * outputSchema is descriptive metadata; only inputSchema is enforced at execution.
 */
@Injectable()
export class CustomMcpService {
  private readonly logger = new Logger(CustomMcpService.name);

  constructor(private readonly prisma: PrismaService, private readonly http: GatewayHttpService, private readonly secrets: GatewaySecretsService) {}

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
    await this.requireManager(tenantId, userId);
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
        authHeader: this.encryptCredential(dto.authHeader),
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

  async update(tenantId: string, id: string, userId: string, dto: UpdateCustomMcpToolDto) {
    await this.requireManager(tenantId, userId);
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
        authHeader: dto.authHeader === undefined ? undefined : this.encryptCredential(dto.authHeader),
        inputSchema: dto.inputSchema ? (dto.inputSchema as any) : undefined,
        outputSchema: dto.outputSchema ? (dto.outputSchema as any) : undefined,
        enabled: dto.enabled ?? undefined,
      },
    });
    return toPublic(updated);
  }

  async remove(tenantId: string, id: string, userId: string) {
    await this.requireManager(tenantId, userId);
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
   * Failures are recorded and returned explicitly for the agent/debugger UI.
   */
  async invoke(
    tenantId: string,
    id: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    expectedRevision?: string,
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
    if (expectedRevision !== undefined && configurationRevision(tool) !== expectedRevision) {
      throw new BadRequestException('HTTP tool configuration changed after task preparation or approval; start a new task');
    }
    if (!tool.enabled) {
      throw new ForbiddenException('tool is disabled');
    }
    // Re-validate endpoint at invoke time — defensive in case it was bypassed
    // somehow (e.g. dataset edited via DB), and to keep the SSRF guard close
    // to the actual fetch.
    this.validateEndpoint(tool.endpoint);
    validateToolArguments({ name: tool.name, inputSchema: tool.inputSchema as Record<string, unknown> }, input);

    const ctrl = new AbortController();
    const abort = () => ctrl.abort(signal?.reason);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), INVOKE_TIMEOUT_MS);
    const startedAt = Date.now();
    let statusCode: number | null = null;
    let output: unknown = null;
    let errorMessage: string | undefined;

    try {
      if (!['GET', 'POST'].includes(tool.method)) throw new BadRequestException('Unsupported HTTP tool method');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'Neptune-CustomMCP/1.0',
        'X-Neptune-Tenant': tenantId,
      };
      if (tool.authHeader) headers['Authorization'] = this.decryptCredential(tool.authHeader);

      const res = await this.http.request(tool.endpoint, {
        method: tool.method,
        headers,
        body: tool.method === 'POST' ? JSON.stringify(input ?? {}) : undefined,
        signal: ctrl.signal,
        timeoutMs: INVOKE_TIMEOUT_MS,
        ...(tool.method === 'GET' ? { query: buildQuery(input) } : {}),
      });
      statusCode = res.status;
      const text = await boundedResponse(res);
      output = tryParseJson(text);

      if (!res.ok) {
        errorMessage = `upstream returned HTTP ${res.status}`;
      }
    } catch (err) {
      errorMessage = signal?.aborted ? 'HTTP tool call cancelled' : ctrl.signal.aborted
        ? `timeout after ${INVOKE_TIMEOUT_MS}ms` : 'HTTP tool request failed; verify configuration and response size';
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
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

  /** Actual requests also resolve and pin DNS in GatewayHttpService. */
  private validateEndpoint(endpoint: string): void {
    try { assertPublicHttpUrl(endpoint); }
    catch { throw new BadRequestException('HTTP tool URL must be a public HTTP(S) address without embedded credentials/query; private origins need administrator approval'); }
  }

  private async requireManager(tenantId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { role: true } });
    if (!membership || !['owner', 'admin'].includes(membership.role)) throw new ForbiddenException('Only workspace administrators may configure HTTP tools');
  }
  private encryptCredential(raw?: string): string | null {
    if (!raw?.trim()) return null;
    if (!/^[\x20-\x7e]{1,2000}$/.test(raw)) throw new BadRequestException('Authorization must be single-line ASCII text');
    return CREDENTIAL_PREFIX + this.secrets.encrypt(raw.trim());
  }
  private decryptCredential(stored: string): string {
    if (!stored.startsWith(CREDENTIAL_PREFIX)) throw new BadRequestException('Legacy HTTP tool credential must be saved again by an administrator');
    return this.secrets.decrypt(stored.slice(CREDENTIAL_PREFIX.length));
  }

  private validateInputSchema(schema: Record<string, unknown>): void {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      throw new BadRequestException('inputSchema must be a JSON object');
    }
    const t = (schema as any).type;
    if (t !== 'object') {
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
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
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
    endpoint: redactUrl(tool.endpoint),
    method: tool.method,
    hasAuthHeader: !!tool.authHeader,
    credentialState: !tool.authHeader ? 'none' : tool.authHeader.startsWith(CREDENTIAL_PREFIX) ? 'encrypted' : 'requires_resave',
    revision: configurationRevision(tool),
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    enabled: tool.enabled,
    createdBy: tool.createdBy,
    createdAt: tool.createdAt,
    updatedAt: tool.updatedAt,
  };
}
function configurationRevision(tool: CustomMcpTool): string {
  return createHash('sha256').update(JSON.stringify([tool.id, tool.tenantId, tool.endpoint, tool.method, tool.authHeader, tool.enabled, tool.inputSchema, tool.updatedAt?.toISOString()])).digest('hex');
}

/** GET arguments are encoded only after the base URL has passed security checks. */
function buildQuery(input: Record<string, unknown>): Record<string, string> {
  const query: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(input ?? {})) {
    if (v == null) continue;
    if (typeof v === 'object') throw new BadRequestException('GET HTTP tools only accept scalar query arguments');
    query[k] = String(v);
  }
  return query;
}

async function boundedResponse(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader(); const chunks: Buffer[] = []; let length = 0;
  try {
    if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) throw new Error('Response too large');
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      length += chunk.value.byteLength; if (length > MAX_RESPONSE_BYTES) throw new Error('Response too large');
      chunks.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { try { await reader.cancel(); } catch { /* Already closed. */ } reader.releaseLock(); }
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

/** Redact userinfo and query for logging. */
function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '(unparseable)';
  }
}
