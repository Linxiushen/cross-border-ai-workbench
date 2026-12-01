import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ModelGatewayService } from './model-gateway.service';
import { GatewayHttpService } from './gateway-http.service';
import { GatewaySecretsService } from './gateway-secrets.service';
import { GatewayLlmTransport } from '../agent/runtime/gateway-llm.transport';
import { gatewayFixtureFrames } from './gateway-sse.fixture';

describe('gateway capability probe against a local fake provider', () => {
  let server: Server;
  let origin: string;
  let row: any;
  let service: ModelGatewayService;
  let requests: Array<{ path: string; body: any }>;
  let consumeToolResult: boolean;
  let strictThinking: boolean | undefined;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push({ path: req.url!, body });
      if (strictThinking !== undefined && (!body.stream || body.tool_choice !== undefined || body.enable_thinking !== strictThinking || body.max_completion_tokens !== 512)) {
        res.writeHead(400); res.end('Rejected incompatible streaming/thinking probe parameters'); return;
      }
      const responses = req.url === '/v1/responses';
      const anthropic = req.url === '/v1/messages';
      let payload: any;
      if (requests.length === 1) payload = responses
        ? { status: 'completed', output: [{ type: 'reasoning', encrypted_content: 'opaque-replay-state' }, { type: 'function_call', id: 'item-1', call_id: 'call-1', name: 'workstation_probe', arguments: '{"value":"OK"}' }] }
        : anthropic ? { content: [{ type: 'tool_use', id: 'call-1', name: 'workstation_probe', input: { value: 'OK' } }], stop_reason: 'tool_use' }
          : { choices: [{ message: { role: 'assistant', content: null, reasoning_content: 'transient-state', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'workstation_probe', arguments: '{"value":"OK"}' } }] }, finish_reason: 'tool_calls' }] };
      else {
        const output = consumeToolResult ? responses ? body.input.at(-1).output : anthropic ? body.messages.at(-1).content[0].content : body.messages.at(-1).content : 'OK';
        payload = responses ? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }] }
          : anthropic ? { content: [{ type: 'text', text: output }], stop_reason: 'end_turn' }
            : { choices: [{ message: { role: 'assistant', content: output }, finish_reason: 'stop' }] };
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(gatewayFixtureFrames(payload));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    requests = []; consumeToolResult = true; strictThinking = undefined;
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    row = { id: 'c1', tenantId: 't1', name: 'Local fake provider', source: 'custom', protocol: 'openai_chat_completions', baseUrl: `${origin}/v1`, encryptedApiKey: null, keyHint: null, defaultModel: 'test-model', enabled: true, models: [], health: 'untested', lastError: null, lastTestedAt: null, createdBy: 'u1', createdAt: new Date(), updatedAt: new Date() };
    const prisma: any = {
      membership: { findUnique: async () => ({ role: 'owner' }) },
      tenantModelConnection: {
        findFirst: async () => ({ ...row }),
        updateMany: async ({ where, data }) => {
          if (where.updatedAt.getTime() !== row.updatedAt.getTime() || JSON.stringify(where.models.equals) !== JSON.stringify(row.models)) return { count: 0 };
          Object.assign(row, data); return { count: 1 };
        },
      },
    };
    const http = new GatewayHttpService();
    service = new ModelGatewayService(prisma, new GatewaySecretsService(), http, new GatewayLlmTransport(http));
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'])('verifies the real HTTP tool-result continuation for %s', async (protocol) => {
    row.protocol = protocol;
    const result = await service.test('t1', 'u1', 'c1', { toolCalling: true });
    expect(result.connection.health).toBe('ok');
    expect(result.connection.modelCapabilities[0]).toMatchObject({ modelId: 'test-model', toolCalling: true, toolCallingVerified: true });
    expect(requests).toHaveLength(2);
    expect(requests.every((request) => request.body.stream === true && request.body.tool_choice === undefined)).toBe(true);
    expect(requests[1].body.tools).toEqual(requests[0].body.tools);
    expect(requests[1].body.tool_choice).toBeUndefined();
    if (protocol === 'openai_responses') {
      expect(requests[1].body.input).toContainEqual({ type: 'reasoning', encrypted_content: 'opaque-replay-state' });
      expect(requests[1].body.input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: 'call-1', output: expect.stringMatching(/^workstation_probe_/) });
      expect(requests[1].body.store).toBe(false);
    } else if (protocol === 'anthropic_messages') {
      expect(requests[1].body.messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call-1', content: expect.stringMatching(/^workstation_probe_/) });
    } else {
      expect(requests[1].body.messages.at(-2).reasoning_content).toBe('transient-state');
      expect(requests[1].body.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call-1', content: expect.stringMatching(/^workstation_probe_/) });
    }
    expect(JSON.stringify(result)).not.toMatch(/opaque-replay-state|transient-state/);
  });

  it('does not certify a provider that can call a tool but ignores the actual tool result', async () => {
    consumeToolResult = false;
    const result = await service.test('t1', 'u1', 'c1', { toolCalling: true });
    expect(result.connection.health).toBe('error');
    expect(result.message).toContain('failed to consume its result');
    expect(result.connection.modelCapabilities[0]).toMatchObject({ toolCalling: null, toolCallingVerified: false, toolProbeStatus: 'failed' });
  });

  it.each([false, true])('verifies a streaming-only Bailian provider without forced tool choice, thinking=%s', async (thinking) => {
    strictThinking = thinking;
    row.source = 'dashscope';
    row.models = [{ id: 'test-model', capabilities: { enableThinking: thinking, maxOutputTokens: 512, outputTokenParameter: 'max_completion_tokens' } }];
    const result = await service.test('t1', 'u1', 'c1', { toolCalling: true });
    expect(result).toMatchObject({ toolCalling: true, connection: { health: 'ok' } });
    expect(requests).toHaveLength(2);
    expect(requests[1].body.messages.at(-2)).toMatchObject({ reasoning_content: 'transient-state' });
    expect(requests[1].body.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringMatching(/^workstation_probe_/) });
  });
});
