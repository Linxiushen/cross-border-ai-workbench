import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelGatewayService } from './model-gateway.service';
import { GatewaySecretsService } from './gateway-secrets.service';
import { GatewayHttpService } from './gateway-http.service';
import { PrismaService } from '../../common/prisma.service';
import { GatewayLlmTransport } from '../agent/runtime/gateway-llm.transport';
import { gatewayFixtureResponse as sseResponse } from './gateway-sse.fixture';

const fixture = () => ({
  id: 'connection-1', tenantId: 'tenant-1', name: 'Test gateway', source: 'custom',
  protocol: 'openai_chat_completions', baseUrl: 'https://gateway.example.com/v1',
  encryptedApiKey: null, keyHint: null, defaultModel: 'model-a', enabled: true,
  models: ['model-b'], health: 'untested', lastError: null, lastTestedAt: null,
  createdBy: 'user-1', createdAt: new Date(), updatedAt: new Date(),
});

describe('ModelGatewayService', () => {
  let row: ReturnType<typeof fixture>;
  let prisma: any;
  let http: any;
  let service: ModelGatewayService;
  beforeEach(() => {
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', 'a'.repeat(64));
    row = fixture();
    prisma = {
      membership: { findUnique: vi.fn().mockResolvedValue({ role: 'owner' }) },
      tenantModelConnection: {
        findFirst: vi.fn().mockImplementation(async () => ({ ...row })), findMany: vi.fn().mockResolvedValue([row]),
        create: vi.fn().mockImplementation(async ({ data }) => ({ ...row, ...data })),
        update: vi.fn().mockImplementation(async ({ data }) => {
          Object.assign(row, data, { updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)) });
          return { ...row };
        }),
        updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
          if (where.id !== row.id || where.tenantId !== row.tenantId || where.updatedAt.getTime() !== row.updatedAt.getTime()) return { count: 0 };
          if (['protocol', 'source', 'baseUrl', 'encryptedApiKey', 'defaultModel', 'enabled'].some((key) => where[key] !== row[key]) || JSON.stringify(where.models.equals) !== JSON.stringify(row.models)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
        delete: vi.fn().mockResolvedValue(row),
      },
    };
    http = { validateUrl: vi.fn((url: string) => new URL(url)), request: vi.fn() };
    service = new ModelGatewayService(prisma as PrismaService, new GatewaySecretsService(), http as GatewayHttpService, new GatewayLlmTransport(http as GatewayHttpService));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('requires tenant manager permission before any mutation', async () => {
    prisma.membership.findUnique.mockResolvedValue({ role: 'viewer' });
    await expect(service.remove('tenant-1', 'user-1', row.id)).rejects.toThrow(/owner or admin/);
    expect(prisma.tenantModelConnection.delete).not.toHaveBeenCalled();
  });
  it('scopes reads and resolution to the authenticated tenant', async () => {
    prisma.tenantModelConnection.findFirst.mockResolvedValue(null);
    await expect(service.resolve('tenant-2', row.id)).rejects.toThrow(/not found/);
    expect(prisma.tenantModelConnection.findFirst).toHaveBeenCalledWith({ where: { id: row.id, tenantId: 'tenant-2' } });
  });
  it('never falls back from a disabled connection', async () => {
    row.enabled = false;
    await expect(service.resolve('tenant-1', row.id)).rejects.toThrow(/disabled/);
  });
  it('resolves explicit model selection and decrypted credentials only inside the server', async () => {
    const encrypted = new GatewaySecretsService().encrypt('test-credential');
    (row as any).encryptedApiKey = encrypted;
    const resolved = await service.resolve('tenant-1', row.id, 'model-c');
    expect(resolved).toMatchObject({ modelId: 'model-c', apiKey: 'test-credential' });
    expect(JSON.stringify(await service.list('tenant-1'))).not.toContain('test-credential');
    expect(JSON.stringify(await service.list('tenant-1'))).not.toContain(encrypted);
  });
  it('encrypts credentials on create and exposes only connection metadata', async () => {
    const result = await service.create('tenant-1', 'user-1', {
      name: ' Other ', source: 'sub2api', protocol: 'openai_chat_completions', baseUrl: row.baseUrl, apiKey: 'test-credential',
    });
    expect(result.name).toBe('Other');
    const saved = prisma.tenantModelConnection.create.mock.calls[0][0].data;
    expect(saved.encryptedApiKey).not.toBe('test-credential');
    expect(new GatewaySecretsService().decrypt(saved.encryptedApiKey)).toBe('test-credential');
    expect(result).not.toHaveProperty('encryptedApiKey');
  });
  it('retains credentials on ordinary edits and resets validation after changing the endpoint', async () => {
    await service.update('tenant-1', 'user-1', row.id, { baseUrl: 'https://new.example.com/v1' });
    const data = prisma.tenantModelConnection.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('encryptedApiKey');
    expect(data).toMatchObject({ health: 'untested', models: [], lastError: null });
  });
  it('discovers and deduplicates real upstream models without claiming generation health', async () => {
    http.request.mockResolvedValue(Response.json({ data: [{ id: 'model-c' }, { id: 'model-c' }, { id: 'model-d' }] }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect('models' in result ? result.models : []).toEqual(['model-c', 'model-d']);
    expect(result.connection.health).toBe('untested');
    expect(http.request.mock.calls[0][0]).toBe('https://gateway.example.com/v1/models');
  });

  it('enriches exact compatible model IDs from the same-origin Bailian catalogue without widening the inventory or overwriting overrides', async () => {
    row.source = 'dashscope'; row.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    (row as any).encryptedApiKey = new GatewaySecretsService().encrypt('catalogue-test-key');
    (row as any).models = [{ id: 'model-a', capabilities: { contextWindowTokens: 16000, enableThinking: false } }];
    http.request.mockImplementation(async (url) => url.endsWith('/api/v1/models') ? Response.json({ success: true, output: { total: 2, models: [
      { model: 'model-a', features: ['function-calling'], model_info: { context_window: 128000, max_input_tokens: 120000, max_output_tokens: 8192 } },
      { model: 'native-only-media', features: [], inference_metadata: { request_modality: ['Text'], response_modality: ['Image'] } },
    ] } }) : Response.json({ data: [{ id: 'model-a' }, { id: 'unknown-route' }] }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect('models' in result && result.models).toEqual(['model-a', 'unknown-route']);
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'model-a')).toMatchObject({ toolCalling: true, contextWindowTokens: 16000, maxInputTokens: 120000, maxOutputTokens: 8192, enableThinking: false, toolCallingVerified: false });
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'unknown-route')?.toolCalling).toBeNull();
    expect(result.connection.health).toBe('untested');
    expect(JSON.stringify(result)).not.toContain('catalogue-test-key');
    expect(http.request).toHaveBeenCalledTimes(2);
  });

  it('falls back from an unavailable compatible list to explicitly declared native text/tool models, preserving manual aliases', async () => {
    row.source = 'dashscope'; row.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    (row as any).encryptedApiKey = new GatewaySecretsService().encrypt('catalogue-test-key');
    (row as any).models = [{ id: 'manual-alias', capabilities: { maxOutputTokens: 512 } }];
    http.request.mockImplementation(async (url) => url.endsWith('/api/v1/models') ? Response.json({ success: true, output: { total: 4, models: [
      { model: 'native-agent', features: ['function-calling'], inference_metadata: { request_modality: ['Text', 'Image'], response_modality: ['Text'] }, model_info: { context_window: 128000 } },
      { model: 'native-media', features: [], inference_metadata: { request_modality: ['Text'], response_modality: ['Image'] } },
      { model: 'native-embedding', features: [], inference_metadata: { request_modality: ['Text'], response_modality: ['Text'] } },
      { model: 'unknown-mode', features: ['function-calling'] },
    ] } }) : new Response('No compatible model listing', { status: 404 }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect('models' in result && result.models).toEqual(['native-agent']);
    expect(result.connection.models).toEqual(['model-a', 'native-agent', 'manual-alias']);
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'native-agent')).toMatchObject({ toolCalling: true, vision: true, contextWindowTokens: 128000, toolCallingVerified: false });
    expect(result.message).toContain('provider declarations');
  });

  it('keeps successful compatible discovery when optional native metadata is unavailable, with no credential body reflected', async () => {
    row.source = 'dashscope'; row.baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
    (row as any).encryptedApiKey = new GatewaySecretsService().encrypt('catalogue-test-key');
    http.request.mockImplementation(async (url) => url.endsWith('/api/v1/models') ? new Response('secret-provider-diagnostics', { status: 403 }) : Response.json({ data: [{ id: 'model-a' }] }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect('models' in result && result.models).toEqual(['model-a']);
    expect(result.connection.health).toBe('untested');
    expect(result.connection.modelCapabilities[0]).toMatchObject({ toolCalling: null, toolCallingVerified: false });
    expect(JSON.stringify(result)).not.toMatch(/secret-provider-diagnostics|catalogue-test-key/);
  });

  it('does not route native discovery credentials to a custom proxy even when its source is dashscope', async () => {
    row.source = 'dashscope';
    http.request.mockResolvedValue(Response.json({ data: [{ id: 'model-a' }] }));
    await service.discover('tenant-1', 'user-1', row.id);
    expect(http.request).toHaveBeenCalledExactlyOnceWith('https://gateway.example.com/v1/models', expect.any(Object));
  });
  it('only marks a connection healthy after actual generated text', async () => {
    http.request.mockResolvedValue(sseResponse({ choices: [{ message: { content: 'OK' } }] }));
    const result = await service.test('tenant-1', 'user-1', row.id, { modelId: 'model-b' });
    expect(result.connection.health).toBe('ok');
    expect(JSON.parse(http.request.mock.calls[0][1].body)).toMatchObject({ model: 'model-b', max_tokens: 32, stream: true, stream_options: { include_usage: true } });
  });
  it('supports Anthropic messages authentication and response structure', async () => {
    row.protocol = 'anthropic_messages';
    http.request.mockResolvedValue(sseResponse({ content: [{ type: 'text', text: 'OK' }] }));
    const result = await service.test('tenant-1', 'user-1', row.id);
    expect(result.connection.health).toBe('ok');
    expect(http.request.mock.calls[0][0]).toBe('https://gateway.example.com/v1/messages');
    expect(http.request.mock.calls[0][1].headers['anthropic-version']).toBe('2023-06-01');
  });
  it('probes Responses without persisting upstream conversations and requires completed output', async () => {
    row.protocol = 'openai_responses';
    http.request.mockResolvedValue(sseResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] }));
    expect((await service.test('tenant-1', 'user-1', row.id)).connection.health).toBe('ok');
    expect(http.request.mock.calls[0][0]).toBe('https://gateway.example.com/v1/responses');
    expect(JSON.parse(http.request.mock.calls[0][1].body)).toMatchObject({ store: false, stream: true, input: [{ role: 'user', content: [{ type: 'input_text', text: 'Reply with the single word OK.' }] }] });
    http.request.mockResolvedValue(sseResponse({ status: 'incomplete', output: [{ type: 'message', content: [{ type: 'output_text', text: 'partial' }] }] }));
    expect((await service.test('tenant-1', 'user-1', row.id)).connection.health).toBe('error');
  });

  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'])('checks actual function arguments for the %s tool capability probe', async (protocol) => {
    row.protocol = protocol;
    const payload = protocol === 'openai_chat_completions' ? { choices: [{ message: { tool_calls: [{ id: 'call-probe', function: { name: 'workstation_probe', arguments: '{"value":"OK"}' } }] } }] }
      : protocol === 'anthropic_messages' ? { content: [{ type: 'tool_use', id: 'call-probe', name: 'workstation_probe', input: { value: 'OK' } }] }
        : { status: 'completed', output: [{ type: 'function_call', id: 'item-probe', call_id: 'call-probe', name: 'workstation_probe', arguments: '{"value":"OK"}' }] };
    http.request.mockImplementation(async (_url, init) => {
      const body = JSON.parse(init.body);
      const output = protocol === 'openai_responses' ? body.input.at(-1).output : protocol === 'anthropic_messages' ? body.messages.at(-1).content[0]?.content : body.messages.at(-1).content;
      if (typeof output !== 'string' || !output.startsWith('workstation_probe_')) return sseResponse(payload);
      return sseResponse(protocol === 'openai_chat_completions' ? { choices: [{ message: { content: output } }] }
        : protocol === 'anthropic_messages' ? { content: [{ type: 'text', text: output }] }
          : { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }] });
    });
    const result = await service.test('tenant-1', 'user-1', row.id, { toolCalling: true });
    expect(result).toMatchObject({ toolCalling: true, connection: { health: 'ok' } });
    expect(JSON.parse(http.request.mock.calls[0][1].body)).toHaveProperty('tools');
    expect(http.request).toHaveBeenCalledTimes(2);
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'model-a')).toMatchObject({ toolCalling: true, toolCallingVerified: true, toolProbeStatus: 'passed' });
    http.request.mockResolvedValue(sseResponse({ choices: [{ message: { content: 'I would call that tool.' } }] }));
    expect((await service.test('tenant-1', 'user-1', row.id, { toolCalling: true })).connection.health).toBe('error');
  });

  it.each([
    { name: 'workstation_probe', arguments: '{"value":"WRONG"}' },
    { name: 'workstation_probe', arguments: '{"value":"OK","extra":true}' },
    { name: 'different_tool', arguments: '{"value":"OK"}' },
  ])('rejects an invalid streaming echo call before a continuation: %j', async (call) => {
    http.request.mockResolvedValue(sseResponse({ choices: [{ message: { tool_calls: [{ id: 'probe-call', function: call }] } }] }));
    const result = await service.test('tenant-1', 'user-1', row.id, { toolCalling: true });
    expect(result.connection.health).toBe('error');
    expect(result.message).toContain('valid function call');
    expect(http.request).toHaveBeenCalledOnce();
  });

  it('discards an in-flight streaming tool probe when its model settings change before the echo continuation', async () => {
    http.request.mockImplementation(async () => {
      (row as any).models = [{ id: 'model-a', capabilities: { enableThinking: false } }];
      return sseResponse({ choices: [{ message: { tool_calls: [{ id: 'probe-call', function: { name: 'workstation_probe', arguments: '{"value":"OK"}' } }] } }] });
    });
    const result = await service.test('tenant-1', 'user-1', row.id, { toolCalling: true });
    expect(result.message).toContain('results discarded');
    expect(result.connection.health).toBe('untested');
    expect(http.request).toHaveBeenCalledOnce();
  });

  it('sanitizes upstream errors and does not reflect their bodies', async () => {
    http.request.mockResolvedValue(new Response('test-credential is invalid', { status: 401 }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect(result.connection.health).toBe('error');
    expect(result.message).toContain('HTTP 401');
    expect(JSON.stringify(result)).not.toContain('test-credential');
  });

  it.each([
    [401, /鉴权/], [403, /模型开通.*业务空间.*免费额度/], [429, /限流或配额/], [400, /参数或接口协议/], [503, /上游服务暂时故障/],
  ])('retains safe HTTP %s diagnostics in a failed SSE probe without reading the error body or retrying', async (status, detail) => {
    const response = new Response('private-upstream-body-and-credential', { status });
    const readBody = vi.spyOn(response.body!, 'getReader');
    http.request.mockResolvedValue(response);
    const result = await service.test('tenant-1', 'user-1', row.id, { toolCalling: true });
    expect(result.connection.health).toBe('error');
    expect(result.message).toContain(`HTTP ${status}`);
    expect(result.message).toMatch(detail);
    expect(result.connection.lastError).toBe(result.message);
    expect(result.connection.modelCapabilities[0]).toMatchObject({ toolCallingVerified: false, toolProbeStatus: 'failed' });
    expect(JSON.stringify(result)).not.toContain('private-upstream-body-and-credential');
    expect(readBody).not.toHaveBeenCalled();
    expect(http.request).toHaveBeenCalledOnce();
  });
  it('does not accept a models list as proof that inference worked', async () => {
    http.request.mockResolvedValue(Response.json({ data: [{ id: 'model-a' }] }));
    const result = await service.test('tenant-1', 'user-1', row.id);
    expect(result.connection.health).toBe('error');
    expect(result.message).toContain('Gateway request failed');
  });
  it('returns enabled models with their connection identity', async () => {
    const models = await service.models('tenant-1');
    expect(models).toEqual(['model-a', 'model-b'].map((modelId) => ({ connectionId: row.id, connectionName: row.name, protocol: row.protocol, modelId, capabilities: { toolCalling: null, vision: null, toolCallingVerified: false, toolProbeStatus: 'untested' } })));
    expect(prisma.tenantModelConnection.findMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', enabled: true });
  });

  it('persists model overrides without clearing other models and invalidates only that model verification', async () => {
    (row as any).models = [{ id: 'model-a', toolProbe: { status: 'passed', testedAt: new Date().toISOString() } }, { id: 'model-b', capabilities: { toolCalling: false } }];
    const result = await service.update('tenant-1', 'user-1', row.id, { modelConfigs: [{ modelId: 'model-a', contextWindowTokens: 128000, maxOutputTokens: 2048, toolCalling: true, reasoningEffort: 'low' }] });
    expect(result.modelCapabilities.find((model) => model.modelId === 'model-a')).toMatchObject({ toolCalling: true, contextWindowTokens: 128000, maxOutputTokens: 2048, toolCallingVerified: false, toolProbeStatus: 'untested', reasoningEffort: 'low' });
    expect(result.modelCapabilities.find((model) => model.modelId === 'model-b')?.toolCalling).toBe(false);
    expect((await service.resolve('tenant-1', row.id)).capabilities).toMatchObject({ contextWindowTokens: 128000, maxOutputTokens: 2048 });
    await expect(service.update('tenant-1', 'user-1', row.id, { modelConfigs: [{ modelId: 'model-a', contextWindowTokens: 8192, maxOutputTokens: 8192 }] })).rejects.toThrow(/smaller than its context/);
  });

  it('preserves the explicit false thinking toggle, maximum reasoning effort and independent input budget through save/list/resolve', async () => {
    row.source = 'dashscope';
    const config = { modelId: 'model-a', enableThinking: false, reasoningEffort: 'max' as const, maxInputTokens: 9000, outputTokenParameter: 'max_completion_tokens' as const };
    const saved = await service.update('tenant-1', 'user-1', row.id, { modelConfigs: [config] });
    expect(saved.modelCapabilities[0]).toMatchObject(config);
    const { modelId: _modelId, ...settings } = config;
    expect((await service.resolve('tenant-1', row.id)).capabilities).toMatchObject(settings);
    expect((await service.list('tenant-1'))[0].modelCapabilities[0]).toMatchObject(config);
  });

  it('keeps capability settings when an ordinary edit resubmits unchanged endpoint fields', async () => {
    (row as any).models = [{ id: 'model-a', capabilities: { toolCalling: true, contextWindowTokens: 16000 }, toolProbe: { status: 'passed', testedAt: new Date().toISOString() } }];
    const result = await service.update('tenant-1', 'user-1', row.id, { name: 'Renamed', baseUrl: row.baseUrl, protocol: 'openai_chat_completions', source: row.source });
    expect(result.modelCapabilities[0]).toMatchObject({ contextWindowTokens: 16000, toolCallingVerified: true });
    expect(prisma.tenantModelConnection.update.mock.calls[0][0].data).not.toHaveProperty('models');
  });

  it('retains manual model overrides when discovery refreshes explicit provider metadata', async () => {
    (row as any).models = [{ id: 'model-a', capabilities: { contextWindowTokens: 16000 } }];
    http.request.mockResolvedValue(Response.json({ data: [{ id: 'model-a', supported_parameters: ['tools', 'max_tokens'], context_length: 128000, architecture: { input_modalities: ['text'] } }, { id: 'text-only', supported_parameters: ['max_tokens'] }] }));
    const result = await service.discover('tenant-1', 'user-1', row.id);
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'model-a')).toMatchObject({ toolCalling: true, toolCallingVerified: false, vision: false, contextWindowTokens: 16000 });
    expect(result.connection.modelCapabilities.find((model) => model.modelId === 'text-only')?.toolCalling).toBe(false);
  });

  it('discards successful generation from an old key after credentials change in flight', async () => {
    let finish!: (response: Response) => void;
    http.request.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve; }));
    const pending = service.test('tenant-1', 'user-1', row.id);
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledOnce());
    await service.update('tenant-1', 'user-1', row.id, { apiKey: 'new-test-credential' });
    finish(sseResponse({ choices: [{ message: { content: 'OK' } }] }));
    const result = await pending;
    expect(result.message).toContain('results discarded');
    expect(result.connection.health).toBe('untested');
    expect(result.connection.lastTestedAt).toBeNull();
    expect(new GatewaySecretsService().decrypt((row as any).encryptedApiKey)).toBe('new-test-credential');
    expect(row.health).toBe('untested');
  });

  it('does not cache discovered models from an endpoint that was replaced during discovery', async () => {
    let finish!: (response: Response) => void;
    http.request.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve; }));
    const pending = service.discover('tenant-1', 'user-1', row.id);
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledOnce());
    await service.update('tenant-1', 'user-1', row.id, { baseUrl: 'https://new.example.com/v1' });
    finish(Response.json({ data: [{ id: 'old-endpoint-model' }] }));
    const result = await pending;
    expect(result.message).toContain('results discarded');
    expect(result.connection.baseUrl).toBe('https://new.example.com/v1');
    expect(result.connection.models).not.toContain('old-endpoint-model');
    expect(row.models).toEqual([]);
  });

  it('does not mark a new configuration failed when an old probe returns an HTTP error', async () => {
    let finish!: (response: Response) => void;
    http.request.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve; }));
    const pending = service.test('tenant-1', 'user-1', row.id);
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledOnce());
    await service.update('tenant-1', 'user-1', row.id, { protocol: 'anthropic_messages' });
    finish(new Response('Old credential rejected', { status: 401 }));
    const result = await pending;
    expect(result.message).toContain('results discarded');
    expect(result.connection).toMatchObject({ protocol: 'anthropic_messages', health: 'untested', lastError: null });
    expect(row.health).toBe('untested');
  });

  it('detects configuration edits even when timestamp precision leaves updatedAt unchanged', async () => {
    let finish!: (response: Response) => void;
    http.request.mockReturnValue(new Promise<Response>((resolve) => { finish = resolve; }));
    const pending = service.test('tenant-1', 'user-1', row.id);
    await vi.waitFor(() => expect(http.request).toHaveBeenCalledOnce());
    // PostgreSQL/Prisma timestamps have millisecond precision. Compare actual
    // configuration too, rather than relying on time alone as a revision.
    row.baseUrl = 'https://replacement.example.com/v1';
    finish(sseResponse({ choices: [{ message: { content: 'OK' } }] }));
    const result = await pending;
    expect(result.message).toContain('results discarded');
    expect(result.connection).toMatchObject({ baseUrl: row.baseUrl, health: 'untested', lastTestedAt: null });
  });
});
