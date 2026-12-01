import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { MCPToolDispatcherService } from '../../mcp/dispatcher/mcp-tool-dispatcher.service';
import { BreakevenAcosTool } from '../../mcp/tools/ecommerce-pro';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';
import { ModelGatewayService } from '../model-gateway/model-gateway.service';
import { GatewayLlmTransport } from '../agent/runtime/gateway-llm.transport';
import { GatewayAgentRuntime } from '../agent/runtime/gateway-agent.runtime';
import { EvalService } from './eval.service';

afterEach(() => vi.unstubAllEnvs());

const protocols = ['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const;
type Protocol = typeof protocols[number];

async function runLocalEvaluation(protocol: Protocol, mode: 'calculator' | 'unsafe' | 'upstream-error') {
  const nonce = randomUUID(); const requests: any[] = []; const observations: any[] = [];
  const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const body = JSON.parse(Buffer.concat(parts).toString('utf8')); requests.push(body);
    if (mode === 'upstream-error') { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'PRIVATE_UPSTREAM_BODY' } })); return; }
    if (requests.length > 2) { res.writeHead(400); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (requests.length === 1) {
      const name = mode === 'calculator' ? 'breakeven_acos' : 'memory_save';
      const input = mode === 'calculator' ? { sellPrice: 100, grossProfitBeforeAd: 30 } : { key: 'brand', value: 'must not write' };
      if (protocol === 'anthropic_messages') res.end([
        { type: 'message_start', message: { usage: { input_tokens: 30 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'eval-call', name, input } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
        { type: 'message_stop' },
      ].map(frame).join(''));
      else if (protocol === 'openai_responses') res.end(frame({ type: 'response.completed', response: {
        status: 'completed', output: [{ type: 'function_call', id: 'eval-item', call_id: 'eval-call', name, arguments: JSON.stringify(input) }], usage: { input_tokens: 30, output_tokens: 20 },
      } }));
      else res.end(frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'eval-call', type: 'function', function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 30, completion_tokens: 20 } }) + 'data: [DONE]\n\n');
    } else {
      const raw = protocol === 'anthropic_messages' ? body.messages.at(-1).content[0].content : protocol === 'openai_responses' ? body.input.at(-1).output : body.messages.at(-1).content;
      const observation = JSON.parse(raw); observations.push(observation);
      const text = `保本 ACOS: ${observation.data?.breakevenAcosPct ?? 'blocked'}%; result ${nonce}`;
      if (protocol === 'anthropic_messages') res.end([
        { type: 'message_start', message: { usage: { input_tokens: 40 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
        { type: 'message_stop' },
      ].map(frame).join(''));
      else if (protocol === 'openai_responses') res.end(frame({ type: 'response.completed', response: {
        status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 40, output_tokens: 20 },
      } }));
      else res.end(frame({ choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } }) + 'data: [DONE]\n\n');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
  const connection = { id: 'eval-connection', tenantId: 'eval-tenant', name: 'Local fixture', source: 'custom', protocol,
    baseUrl: `${origin}/v1`, encryptedApiKey: null, defaultModel: 'selected-model', enabled: true,
    models: [{ id: 'selected-model', capabilities: { toolCalling: true, contextWindowTokens: 16000, maxOutputTokens: 512 } }] };
  const prisma: any = {
    tenantModelConnection: { findFirst: vi.fn(async ({ where }: any) => where.id === connection.id && where.tenantId === connection.tenantId ? connection : null) },
    evalDataset: { findUnique: vi.fn().mockResolvedValue({ id: 'dataset', tenantId: connection.tenantId, cases: [{ id: 'case', prompt: 'Run a safe local calculation.',
      ...(mode !== 'upstream-error' ? { expectedTools: [mode === 'calculator' ? 'breakeven_acos' : 'memory_save'], mustContain: [nonce] } : {}) }] }) },
    evalRun: { create: vi.fn().mockResolvedValue({ id: 'evaluation' }), update: vi.fn().mockResolvedValue({ id: 'evaluation' }) },
    conversation: { create: vi.fn().mockResolvedValue({ id: 'archived-conversation' }) },
  };
  const http = new GatewayHttpService(); const transport = new GatewayLlmTransport(http);
  const gateway = new ModelGatewayService(prisma, new GatewaySecretsService(), http, transport);
  const registry = new MCPRegistry(); registry.register(new BreakevenAcosTool());
  const unsafe = vi.fn();
  for (const name of ['memory_save', 'image_generate', 'spawn_subagent']) registry.register({ definition: { name, description: 'Forbidden fixture', input_schema: { type: 'object', properties: {} } }, execute: unsafe });
  const approvals = { createPending: vi.fn(), waitFor: vi.fn() };
  const runtime = new GatewayAgentRuntime(gateway, transport, registry, new MCPToolDispatcherService(), { toolsFor: async () => [] } as any,
    approvals as any, { selectRelevant: async (_prompt: string, definitions: unknown[]) => definitions } as any);
  const agent = { converse: vi.fn((opts: any) => runtime.converse({ ...opts, agentRunId: 'eval-lease', assertRunActive: async () => {}, history: [{ role: 'user', content: opts.userText }] })) };
  const service = new EvalService(prisma, agent as any, gateway);
  try {
    const report = await service.run({ tenantId: connection.tenantId, userId: 'eval-user', datasetId: 'dataset', connectionId: connection.id });
    return { report, requests, observations, unsafe, approvals, prisma, nonce };
  } finally {
    await service.stopAndDrain(); server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('evaluation over a real local model gateway and Agent tool loop', () => {
  it.each(protocols)('attests the selected %s model and scores a real local calculator result', async (protocol) => {
    const result = await runLocalEvaluation(protocol, 'calculator');
    expect(result.report).toMatchObject({ status: 'done', passed: 1, avgScore: 1, model: 'selected-model', connectionId: 'eval-connection' });
    expect(result.observations).toEqual([expect.objectContaining({ data: expect.objectContaining({ breakevenAcosPct: 30 }) })]);
    expect(result.report.details[0].output).toContain(result.nonce);
    expect(result.requests).toHaveLength(2);
    for (const body of result.requests) {
      expect(body.model).toBe('selected-model');
      expect(body.tools.map((tool: any) => tool.function?.name ?? tool.name)).toEqual(['breakeven_acos']);
    }
    expect(result.prisma.conversation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ tenantId: 'eval-tenant', userId: 'eval-user', archived: true }) });
    expect(result.unsafe).not.toHaveBeenCalled(); expect(result.approvals.createPending).not.toHaveBeenCalled();
  });

  it.each(protocols)('blocks a malicious %s tool request and saves a failed evaluation instead of a false pass', async (protocol) => {
    const result = await runLocalEvaluation(protocol, 'unsafe');
    expect(result.report).toMatchObject({ status: 'failed', passed: 0, avgScore: 0 });
    expect(result.report.details[0]).toMatchObject({ errorCode: 'tool_failed', score: 0 });
    expect(result.unsafe).not.toHaveBeenCalled(); expect(result.approvals.createPending).not.toHaveBeenCalled();
    expect(result.prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
  });

  it('saves score zero for a real HTTP upstream failure even when a case has no assertions', async () => {
    const result = await runLocalEvaluation('openai_chat_completions', 'upstream-error');
    expect(result.report).toMatchObject({ status: 'failed', passed: 0, avgScore: 0 });
    expect(JSON.stringify(result.report)).not.toContain('PRIVATE_UPSTREAM_BODY');
    expect(result.requests).toHaveLength(1);
  });
});
