import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { AgentEvent } from '../../../mcp/mcp.types';
import { MCPRegistry } from '../../../mcp/mcp.registry';
import { MCPToolDispatcherService } from '../../../mcp/dispatcher/mcp-tool-dispatcher.service';
import { ModelGatewayService } from '../../model-gateway/model-gateway.service';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../../model-gateway/gateway-secrets.service';
import { GatewayAgentRuntime } from './gateway-agent.runtime';
import { GatewayLlmTransport } from './gateway-llm.transport';
import { DEFAULT_GATEWAY_SYSTEM } from './gateway-system';
import { CONTEXT_TRUST_RULE } from './context-window';
afterEach(() => vi.unstubAllEnvs());

describe('selected gateway Agent over local HTTP', () => {
  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const)('runs the real %s Agent/tool/transport loop with profile grants, model budgets, lease guards and private reasoning replay', async (protocol) => {
    const resultValue = `local-result-${randomUUID()}`;
    const requests: any[] = [];
    const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
    const reasoningDetail = { type: 'reasoning.encrypted', id: 'private-state', index: 0, data: 'private-signature' };
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      const path = protocol === 'anthropic_messages' ? '/v1/messages' : protocol === 'openai_responses' ? '/v1/responses' : '/v1/chat/completions';
      if (req.url !== path || requests.length > 2) { res.writeHead(400); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (requests.length === 1) {
        if (protocol === 'anthropic_messages') {
          res.end([
            { type: 'message_start', message: { usage: { input_tokens: 60 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'private-reasoning' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'private-signature' } },
            { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'real-loop-call', name: 'web_search', input: { query: 'local-only' } } },
            { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
            { type: 'message_stop' },
          ].map(frame).join(''));
        } else if (protocol === 'openai_responses') {
          res.end(frame({ type: 'response.completed', response: { status: 'completed', output: [
            { type: 'reasoning', id: 'private-state', encrypted_content: 'private-signature' },
            { type: 'function_call', id: 'provider-item', call_id: 'real-loop-call', name: 'web_search', arguments: '{"query":"local-only"}' },
          ], usage: { input_tokens: 60, output_tokens: 20 } } }));
        } else {
          res.end(frame({ choices: [{ delta: { reasoning_content: 'private-reasoning', reasoning_details: [reasoningDetail], tool_calls: [{ index: 0, id: 'real-loop-call', type: 'function', function: { name: 'web_search', arguments: '{"query":"local-only"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 60, completion_tokens: 20 } }) + 'data: [DONE]\n\n');
        }
      } else {
        const rawObservation = protocol === 'anthropic_messages' ? body.messages.at(-1).content[0].content : protocol === 'openai_responses' ? body.input.at(-1).output : body.messages.at(-1).content;
        const observation = JSON.parse(rawObservation);
        const text = `本地结果：${observation.data.value}`;
        if (protocol === 'anthropic_messages') {
          res.end([
            { type: 'message_start', message: { usage: { input_tokens: 90 } } },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
            { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 30 } },
            { type: 'message_stop' },
          ].map(frame).join(''));
        } else if (protocol === 'openai_responses') {
          res.end(frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 90, output_tokens: 30 } } }));
        } else {
          res.end(frame({ choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 90, completion_tokens: 30 } }) + 'data: [DONE]\n\n');
        }
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    vi.stubEnv('AGENT_CONTEXT_MODEL_WINDOWS', '{}');
    vi.stubEnv('AGENT_CONTEXT_MAX_INPUT_TOKENS', '64000');
    const row = {
      id: 'local-c1', tenantId: 'local-t1', name: 'Local integration provider', source: 'custom', protocol, baseUrl: `${origin}/v1`,
      encryptedApiKey: null, defaultModel: 'local-model', enabled: true,
      models: [{ id: 'local-model', capabilities: { toolCalling: true, contextWindowTokens: 16000, maxOutputTokens: 512, reasoningEffort: 'low', outputTokenParameter: 'max_completion_tokens' } }],
    };
    const prisma: any = { tenantModelConnection: { findFirst: vi.fn(async () => row) } };
    const http = new GatewayHttpService();
    const gateway = new ModelGatewayService(prisma, new GatewaySecretsService(), http, new GatewayLlmTransport(http));
    const registry = new MCPRegistry();
    const execute = vi.fn(async () => ({ output: { value: resultValue }, provenance: { source: 'synthetic' as const, note: 'local test only' } }));
    registry.register({ definition: { name: 'web_search', description: 'Harmless local test fixture; no network action', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }, execute });
    registry.register({ definition: { name: 'image_generate', description: 'Must not be exposed to the research profile', input_schema: { type: 'object', properties: {} } }, execute: vi.fn() });
    const dynamic: any = { toolsFor: async () => [] };
    const pruner: any = { selectRelevant: async (_text: string, definitions: unknown[]) => definitions };
    const approvals: any = { createPending: vi.fn(), waitFor: vi.fn() };
    const assertRunActive = vi.fn(async () => {});
    const runtime = new GatewayAgentRuntime(gateway, new GatewayLlmTransport(http), registry, new MCPToolDispatcherService(), dynamic, approvals, pruner);
    try {
      const events = await new Promise<AgentEvent[]>((resolve, reject) => {
        const collected: AgentEvent[] = [];
        runtime.converse({ tenantId: row.tenantId, userId: 'local-u1', conversationId: 'local-conversation', agentRunId: 'local-run', assertRunActive, connectionId: row.id,
          modelId: row.defaultModel, profileId: 'research', maxSteps: 4, history: [{ role: 'user', content: '核对本地无副作用测试结果' }] })
          .subscribe({ next: (event) => collected.push(event), error: reject, complete: () => resolve(collected) });
      });
      expect(requests).toHaveLength(2);
      for (const body of requests) {
        expect(body.model).toBe('local-model');
        if (protocol === 'anthropic_messages') expect(body.max_tokens).toBe(512);
        else if (protocol === 'openai_responses') expect(body).toMatchObject({ max_output_tokens: 512, reasoning: { effort: 'low' }, store: false });
        else expect(body).toMatchObject({ max_completion_tokens: 512, reasoning_effort: 'low' });
        expect(body.tools.map((tool: any) => tool.function?.name ?? tool.name)).toEqual(['web_search']);
        expect(body).not.toHaveProperty('temperature');
        const system = protocol === 'anthropic_messages' ? body.system : protocol === 'openai_responses' ? body.instructions : body.messages[0].content;
        expect(system).toContain(DEFAULT_GATEWAY_SYSTEM);
        expect(system).toContain(CONTEXT_TRUST_RULE);
      }
      expect(execute).toHaveBeenCalledExactlyOnceWith({ query: 'local-only' }, expect.objectContaining({ agentRunId: 'local-run', assertRunActive, modelConnectionId: row.id, modelId: row.defaultModel }));
      if (protocol === 'anthropic_messages') {
        expect(requests[1].messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'real-loop-call' });
        expect(requests[1].messages.at(-2).content[0]).toMatchObject({ type: 'thinking', thinking: 'private-reasoning', signature: 'private-signature' });
      } else if (protocol === 'openai_responses') {
        expect(requests[1].input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: 'real-loop-call' });
        expect(requests[1].input).toContainEqual({ type: 'reasoning', id: 'private-state', encrypted_content: 'private-signature' });
      } else {
        expect(requests[1].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'real-loop-call' });
        expect(requests[1].messages.at(-2)).toMatchObject({ reasoning_content: 'private-reasoning', reasoning_details: [reasoningDetail] });
      }
      const rawObservation = protocol === 'anthropic_messages' ? requests[1].messages.at(-1).content[0].content : protocol === 'openai_responses' ? requests[1].input.at(-1).output : requests[1].messages.at(-1).content;
      expect(JSON.parse(rawObservation)).toMatchObject({ data: { value: resultValue }, provenance: { source: 'synthetic' } });
      expect(events.filter((event) => event.type === 'context_window')).toEqual([
        expect.objectContaining({ inputLimitTokens: 13568 }), expect.objectContaining({ inputLimitTokens: 13568 }),
      ]);
      expect(events.filter((event) => event.type === 'model_usage')).toHaveLength(2);
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', output: { value: resultValue } }));
      expect(events).toContainEqual({ type: 'text_delta', delta: `本地结果：${resultValue}` });
      expect(events.at(-1)).toEqual({ type: 'done', conversationId: 'local-conversation' });
      expect(assertRunActive.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(JSON.stringify(events)).not.toMatch(/private-reasoning|private-signature/);
      expect(approvals.createPending).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
