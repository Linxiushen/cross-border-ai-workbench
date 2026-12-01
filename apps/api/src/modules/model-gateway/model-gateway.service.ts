import { BadGatewayException, BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type TenantModelConnection } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';
import { GatewayHttpService } from './gateway-http.service';
import { GatewaySecretsService } from './gateway-secrets.service';
import { CreateModelConnectionDto, GatewayProtocol, TestModelConnectionDto, UpdateModelConnectionDto } from './model-gateway.dto';
import { gatewayUrl } from './gateway-url';
import { randomUUID } from 'node:crypto';
import { effectiveModelCapabilities, gatewayModelRecords, GatewayModelRecord, ModelCapabilities, providerModelCapabilities, safeCapabilitySettings } from './model-capabilities';
import { gatewayAssistantMessage, GatewayCompletion, GatewayLlmTransport, GatewayMessage, GatewayTarget } from '../agent/runtime/gateway-llm.transport';
import { MCPToolDefinition } from '../../mcp/mcp.types';
import { fetchDashScopeCatalog } from './dashscope-catalog';
import { GatewayUpstreamHttpError } from './gateway-upstream.error';
import { runAgentLoop } from '../agent/harness/agent-loop';

export interface ResolvedModelConnection {
  id: string;
  name: string;
  source: string;
  protocol: GatewayProtocol;
  baseUrl: string;
  apiKey: string | undefined;
  modelId: string;
  capabilities: ModelCapabilities;
}

const MODEL_LIMIT = 1000;

@Injectable()
export class ModelGatewayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: GatewaySecretsService,
    private readonly http: GatewayHttpService,
    private readonly transport: GatewayLlmTransport,
  ) {}

  async list(tenantId: string) {
    const rows = await this.prisma.tenantModelConnection.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map(publicConnection);
  }

  async models(tenantId: string) {
    const rows = await this.prisma.tenantModelConnection.findMany({ where: { tenantId, enabled: true }, orderBy: { name: 'asc' }, take: 100 });
    return rows.flatMap((row) => {
      const records = new Map(gatewayModelRecords(row.models).map((record) => [record.id, record]));
      return modelList(row).map((modelId) => ({
        connectionId: row.id, connectionName: row.name, protocol: row.protocol as GatewayProtocol, modelId,
        capabilities: effectiveModelCapabilities(records.get(modelId)),
      }));
    });
  }

  async create(tenantId: string, userId: string, dto: CreateModelConnectionDto) {
    await this.assertManager(tenantId, userId);
    const baseUrl = this.normaliseUrl(dto.baseUrl);
    const apiKey = dto.apiKey?.trim();
    try {
      const row = await this.prisma.tenantModelConnection.create({ data: {
        tenantId, createdBy: userId, name: requiredText(dto.name, 'name', 80),
        source: requiredText(dto.source, 'source', 80), protocol: dto.protocol,
        baseUrl, encryptedApiKey: apiKey ? this.secrets.encrypt(apiKey) : null,
        keyHint: apiKey ? '••••' : null,
        defaultModel: optionalModel(dto.defaultModel), enabled: dto.enabled ?? true,
        ...(dto.modelConfigs ? { models: configuredModels([], dto.modelConfigs) as unknown as Prisma.InputJsonValue } : {}),
      } });
      return publicConnection(row);
    } catch (error: any) { return duplicateError(error); }
  }

  async update(tenantId: string, userId: string, id: string, dto: UpdateModelConnectionDto) {
    await this.assertManager(tenantId, userId);
    const current = await this.require(tenantId, id);
    const nextBaseUrl = dto.baseUrl !== undefined ? this.normaliseUrl(dto.baseUrl) : undefined;
    const nextSource = dto.source !== undefined ? requiredText(dto.source, 'source', 80) : undefined;
    const reset = (nextBaseUrl !== undefined && nextBaseUrl !== current.baseUrl) ||
      (dto.protocol !== undefined && dto.protocol !== current.protocol) ||
      (nextSource !== undefined && nextSource !== current.source) || dto.apiKey !== undefined;
    const apiKey = dto.apiKey?.trim();
    try {
      const row = await this.prisma.tenantModelConnection.update({ where: { id }, data: {
        ...(dto.name !== undefined ? { name: requiredText(dto.name, 'name', 80) } : {}),
        ...(nextSource !== undefined ? { source: nextSource } : {}),
        ...(dto.protocol !== undefined ? { protocol: dto.protocol } : {}),
        ...(nextBaseUrl !== undefined ? { baseUrl: nextBaseUrl } : {}),
        ...(dto.apiKey !== undefined ? { encryptedApiKey: apiKey ? this.secrets.encrypt(apiKey) : null, keyHint: apiKey ? '••••' : null } : {}),
        ...(dto.defaultModel !== undefined ? { defaultModel: optionalModel(dto.defaultModel) } : {}),
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        ...(reset ? { models: [], health: 'untested', lastError: null, lastTestedAt: null } : {}),
        ...(dto.modelConfigs ? { models: configuredModels(reset ? [] : gatewayModelRecords(current.models), dto.modelConfigs) as unknown as Prisma.InputJsonValue } : {}),
      } });
      return publicConnection(row);
    } catch (error: any) { return duplicateError(error); }
  }

  async remove(tenantId: string, userId: string, id: string) {
    await this.assertManager(tenantId, userId);
    await this.require(tenantId, id);
    await this.prisma.tenantModelConnection.delete({ where: { id } });
    return { deleted: true };
  }

  async resolve(tenantId: string, connectionId: string, modelId?: string): Promise<ResolvedModelConnection> {
    const row = await this.require(tenantId, connectionId);
    if (!row.enabled) throw new ForbiddenException('This model gateway connection is disabled');
    const selected = optionalModel(modelId) || row.defaultModel || modelList(row)[0];
    if (!selected) throw new BadRequestException('Choose a model or discover the connection’s models first');
    return {
      id: row.id, name: row.name, source: row.source, protocol: row.protocol as GatewayProtocol,
      baseUrl: row.baseUrl, apiKey: this.apiKey(row), modelId: selected,
      capabilities: capabilitiesFor(row, selected),
    };
  }

  async discover(tenantId: string, userId: string, id: string) {
    await this.assertManager(tenantId, userId);
    const row = await this.require(tenantId, id);
    const started = Date.now();
    try {
      const apiKey = this.apiKey(row);
      const [compatible, native] = await Promise.allSettled([
        (async () => {
          const response = await this.http.request(gatewayUrl(row.baseUrl, 'models'), {
            headers: gatewayHeaders(row.protocol as GatewayProtocol, apiKey), timeoutMs: 15_000,
          });
          const payload = await readGatewayJson(response, 8 * 1024 * 1024);
          const items = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : null;
          if (!items) throw new BadGatewayException('Gateway model list must contain a data or models array');
          if (!items.length) throw new BadGatewayException('Gateway returned no model identifiers; configure a default model manually');
          return items;
        })(),
        fetchDashScopeCatalog(this.http, { source: row.source, baseUrl: row.baseUrl, apiKey }),
      ]);
      // Native metadata is optional, provider-declared evidence. Its failure
      // never discards a working compatible /models inventory. If that endpoint
      // is unavailable, expose only explicit language/tool candidates from the
      // native catalogue, rather than treating every media/embedding model as
      // an Agent model. Actual compatibility still needs the SSE tool probe.
      const catalogue = native.status === 'fulfilled' ? native.value : null;
      const nativeModels = new Map(catalogue?.models.map((model) => [model.id, model]) ?? []);
      const items: unknown[] = compatible.status === 'fulfilled' ? compatible.value : (catalogue?.models.filter((model) =>
        model.providerCapabilities.toolCalling === true &&
        model.declaredMetadata.inputModalities?.some((modality) => modality.toLowerCase() === 'text') &&
        model.declaredMetadata.outputModalities?.some((modality) => modality.toLowerCase() === 'text')) ?? []);
      if (!items.length && compatible.status === 'rejected') throw compatible.reason;
      const previous = new Map(gatewayModelRecords(row.models).map((record) => [record.id, record]));
      const discovered = new Map<string, GatewayModelRecord>();
      for (const item of items) {
        const model = typeof item === 'string' ? item : (item as any)?.id ?? (item as any)?.name;
        if (typeof model !== 'string' || !model.trim() || model.length > 200) continue;
        const modelId = model.trim();
        discovered.set(modelId, { ...previous.get(modelId), id: modelId, providerCapabilities: {
          ...providerModelCapabilities(item), ...safeCapabilitySettings(nativeModels.get(modelId)?.providerCapabilities),
        } });
        if (discovered.size >= MODEL_LIMIT) break;
      }
      const models = [...discovered.keys()];
      if (!models.length) throw new BadGatewayException('Gateway returned no model identifiers; configure a default model manually');
      // Preserve manual aliases/configuration even when /models omits them.
      const retained = [...previous.values()].filter((record) => !discovered.has(record.id) && (Object.keys(record.capabilities ?? {}).length || record.toolProbe));
      const saved = await this.saveProbe(row, { models: [...discovered.values(), ...retained].slice(0, MODEL_LIMIT) as unknown as Prisma.InputJsonValue, lastError: null });
      if (saved.stale) return changedProbe(saved.row, started);
      return { connection: publicConnection(saved.row), models, latencyMs: Date.now() - started,
        ...(catalogue ? { catalogue: { source: 'bailian-native' as const, complete: catalogue.complete, pagesFetched: catalogue.pagesFetched, total: catalogue.total } } : {}),
        message: `Discovered ${models.length} models.${catalogue ? ' Bailian capabilities are provider declarations, not verified executions.' : ''} Run a generation test to verify inference.` };
    } catch (error) { return this.failed(row, started, error); }
  }

  async test(tenantId: string, userId: string, id: string, dto: TestModelConnectionDto = {}) {
    await this.assertManager(tenantId, userId);
    const row = await this.require(tenantId, id);
    const model = optionalModel(dto.modelId) || row.defaultModel || modelList(row)[0];
    if (!model) throw new BadRequestException('Set a default model or discover models before testing generation');
    const started = Date.now();
    try {
      const capabilities = capabilitiesFor(row, model);
      const probeSchema = { type: 'object' as const, properties: { value: { type: 'string', const: 'OK' } }, required: ['value'], additionalProperties: false };
      const probe: MCPToolDefinition = { name: 'workstation_probe', description: 'A harmless local capability check. Echo the provided value.', input_schema: probeSchema };
      const prompt = dto.toolCalling ? 'Call workstation_probe with value OK. Then reply with only its returned value. Do not perform any other action.' : 'Reply with the single word OK.';
      const target: GatewayTarget = {
        id: row.id, name: row.name, source: row.source, protocol: row.protocol as GatewayProtocol,
        baseUrl: row.baseUrl, apiKey: this.apiKey(row), modelId: model,
        // A harmless capability probe may challenge a stale manual declaration.
        // Actual Agent turns still reject explicitly unsupported tools.
        capabilities: dto.toolCalling ? { ...capabilities, toolCalling: null } : capabilities,
      };
      const tools = dto.toolCalling ? [probe] : [];
      const messages: GatewayMessage[] = [{ role: 'user', content: prompt }];
      // The same SSE transport, protocol mapping and private state replay as a
      // real Agent turn. No forced tool_choice: thinking Qwen/Kimi may reject it.
      // One shared deadline bounds the complete two-request probe; no retries.
      const signal = AbortSignal.timeout(180_000);
      const outputTokens = dto.toolCalling || capabilities.reasoningEffort || capabilities.enableThinking ? 1024
        : row.protocol === 'openai_responses' ? 256 : 32;
      const request = () => this.transport.complete(target, 'You are running a harmless connection test. Follow the user instructions exactly.', messages, tools, signal, () => {}, { outputTokens });
      let echo = '';
      const result = await runAgentLoop<TenantModelConnection | null>({
        maxSteps: dto.toolCalling ? 2 : 1, signal,
        step: async (index) => {
          const answer = await request();
          if (index === 1) {
            if (answer.truncated || answer.text.trim() !== echo || answer.toolCalls.length) {
              throw new BadGatewayException('The model could request a tool but failed to consume its result; the Agent tool round-trip is not verified');
            }
            return { kind: 'finish', value: null };
          }
          if (answer.truncated) throw new BadGatewayException('The model reached the output limit during the connection test; adjust thinking or output settings and try again');
          if (!dto.toolCalling) {
            if (!answer.text.trim() || answer.toolCalls.length) throw new BadGatewayException('Gateway returned no generated text with a completed response for the selected protocol');
            return { kind: 'finish', value: null };
          }
          const callId = validToolProbe(answer);
          if (!callId) throw new BadGatewayException('The model did not return a valid function call; select a model with tool-calling support');
          const current = await this.require(tenantId, id);
          if (current.updatedAt.getTime() !== row.updatedAt.getTime() ||
            ['protocol', 'source', 'baseUrl', 'encryptedApiKey', 'defaultModel', 'enabled'].some((key) => (current as any)[key] !== (row as any)[key]) ||
            JSON.stringify(current.models) !== JSON.stringify(row.models)) return { kind: 'finish', value: current };
          return { kind: 'tools', execute: async () => {
            echo = `workstation_probe_${randomUUID()}`;
            messages.push(gatewayAssistantMessage(answer), { role: 'tool', toolCallId: callId, content: echo });
          } };
        },
      });
      if (result.kind !== 'finished') throw new BadGatewayException('Model connection test exceeded its step budget');
      if (result.value) return changedProbe(result.value, started);
      const saved = await this.saveProbe(row, { health: 'ok', lastTestedAt: new Date(), lastError: null,
        ...(dto.toolCalling ? { models: probeModels(row, model, 'passed') } : {}) });
      if (saved.stale) return changedProbe(saved.row, started);
      return { connection: publicConnection(saved.row), latencyMs: Date.now() - started, ...(dto.toolCalling ? { toolCalling: true } : {}), message: dto.toolCalling ? `Tool round-trip succeeded with ${model}: local echo and model continuation verified. No external tool was executed.` : `Generation succeeded with ${model}. This test uses a small amount of upstream tokens.` };
    } catch (error) { return this.failed(row, started, error, dto.toolCalling ? model : undefined); }
  }

  private async assertManager(tenantId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { role: true } });
    if (!membership || !['owner', 'admin'].includes(membership.role)) throw new ForbiddenException('Tenant owner or admin permission is required to manage model gateways');
  }

  private async require(tenantId: string, id: string) {
    const row = await this.prisma.tenantModelConnection.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Model gateway connection not found');
    return row;
  }

  private apiKey(row: TenantModelConnection): string | undefined {
    return row.encryptedApiKey ? this.secrets.decrypt(row.encryptedApiKey) : undefined;
  }

  private normaliseUrl(raw: string): string {
    return this.http.validateUrl(raw).toString().replace(/\/+$/, '');
  }

  private async saveProbe(row: TenantModelConnection, data: Prisma.TenantModelConnectionUpdateManyMutationInput) {
    // A probe authenticates the snapshot read before the network request. An
    // administrator may rotate its key or endpoint while that request runs.
    // Never let the old response validate or populate the new configuration.
    const version = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
    const result = await this.prisma.tenantModelConnection.updateMany({
      where: {
        id: row.id, tenantId: row.tenantId, updatedAt: row.updatedAt,
        // Also compare configuration fields: timestamps have millisecond
        // precision, so a rapid edit may retain the same updatedAt value.
        protocol: row.protocol, source: row.source, baseUrl: row.baseUrl, encryptedApiKey: row.encryptedApiKey,
        defaultModel: row.defaultModel, enabled: row.enabled,
        models: { equals: row.models === null ? Prisma.JsonNull : row.models },
      },
      data: { ...data, updatedAt: version },
    });
    const current = await this.require(row.tenantId, row.id);
    return { row: current, stale: result.count !== 1 || current.updatedAt.getTime() !== version.getTime() };
  }

  private async failed(row: TenantModelConnection, started: number, error: unknown, toolModel?: string) {
    // Never reflect upstream bodies or arbitrary socket errors: both may contain credentials.
    const message = error instanceof GatewayUpstreamHttpError || error instanceof BadGatewayException || error instanceof BadRequestException ? error.message :
      error instanceof Error && /timed out|abort/i.test(error.message) ? 'Gateway request timed out or was cancelled' : 'Gateway request failed; verify the endpoint, credential and protocol';
    const saved = await this.saveProbe(row, { health: 'error', lastTestedAt: new Date(), lastError: message,
      ...(toolModel ? { models: probeModels(row, toolModel, 'failed') } : {}) });
    if (saved.stale) return changedProbe(saved.row, started);
    return { connection: publicConnection(saved.row), latencyMs: Date.now() - started, message };
  }
}

function validToolProbe(answer: GatewayCompletion): string | undefined {
  if (answer.toolCalls.length !== 1) return;
  const call = answer.toolCalls[0];
  if (call.name !== 'workstation_probe') return;
  try {
    const args = JSON.parse(call.arguments);
    return args?.value === 'OK' && Object.keys(args).length === 1 ? call.id : undefined;
  } catch { return; }
}

function capabilitiesFor(row: TenantModelConnection, modelId: string): ModelCapabilities {
  return effectiveModelCapabilities(gatewayModelRecords(row.models).find((record) => record.id === modelId));
}

function probeModels(row: TenantModelConnection, modelId: string, status: 'passed' | 'failed'): Prisma.InputJsonValue {
  const records = new Map(gatewayModelRecords(row.models).map((record) => [record.id, record]));
  records.set(modelId, { ...records.get(modelId), id: modelId, toolProbe: { status, testedAt: new Date().toISOString() } });
  return [...records.values()] as unknown as Prisma.InputJsonValue;
}

function configuredModels(records: GatewayModelRecord[], configs: NonNullable<UpdateModelConnectionDto['modelConfigs']>): GatewayModelRecord[] {
  const updated = new Map(records.map((record) => [record.id, record]));
  for (const config of configs) {
    const id = requiredText(config.modelId, 'model', 200);
    const capabilities = safeCapabilitySettings(config);
    if (capabilities.contextWindowTokens && capabilities.maxOutputTokens && capabilities.maxOutputTokens >= capabilities.contextWindowTokens) {
      throw new BadRequestException('Model output token limit must be smaller than its context window');
    }
    // Explicit configuration replaces the overrides for this model and
    // invalidates its old verification. Other models remain untouched.
    updated.set(id, { id, providerCapabilities: updated.get(id)?.providerCapabilities, capabilities });
  }
  if (updated.size > MODEL_LIMIT) throw new BadRequestException('A connection can contain at most 1000 models');
  return [...updated.values()];
}

function changedProbe(row: TenantModelConnection, started: number) {
  return {
    connection: publicConnection(row), models: modelList(row), latencyMs: Date.now() - started,
    message: 'Connection changed while the probe was running; results discarded. Run discovery or the generation test again.',
  };
}

function modelList(row: TenantModelConnection): string[] {
  const models = gatewayModelRecords(row.models).map((record) => record.id);
  return [...new Set([...(row.defaultModel ? [row.defaultModel] : []), ...models])];
}

function publicConnection(row: TenantModelConnection) {
  const models = modelList(row);
  const records = new Map(gatewayModelRecords(row.models).map((record) => [record.id, record]));
  return {
    id: row.id, name: row.name, source: row.source, protocol: row.protocol as GatewayProtocol,
    baseUrl: row.baseUrl, defaultModel: row.defaultModel, enabled: row.enabled,
    models, health: row.health as 'untested' | 'ok' | 'error',
    modelCapabilities: models.map((modelId) => ({ modelId, ...effectiveModelCapabilities(records.get(modelId)) })),
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null, lastError: row.lastError,
    keyHint: row.keyHint, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

function requiredText(value: string, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new BadRequestException(`${label} must contain 1–${max} characters`);
  return value.trim();
}

function optionalModel(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requiredText(value, 'model', 200);
}

function duplicateError(error: any): never {
  if (error?.code === 'P2002') throw new BadRequestException('A model connection with this name already exists');
  throw error;
}

export function gatewayHeaders(protocol: GatewayProtocol, apiKey?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    ...(protocol === 'anthropic_messages' ? { 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) } :
      apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

async function readGatewayJson(response: Response, maxBytes = 1024 * 1024): Promise<any> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new BadGatewayException(`Gateway returned HTTP ${response.status}; verify the credential, endpoint and model`);
  }
  if (!response.body) throw new BadGatewayException('Gateway returned an empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new BadGatewayException('Gateway JSON response exceeded the size limit');
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new BadGatewayException('Gateway returned invalid JSON'); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
