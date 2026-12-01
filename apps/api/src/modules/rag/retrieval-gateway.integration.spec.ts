import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { KnowledgeSearchTool } from '../../mcp/tools/knowledge-search.tool';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';
import { ModelGatewayService } from '../model-gateway/model-gateway.service';
import { GatewayLlmTransport } from '../agent/runtime/gateway-llm.transport';
import { StructuredOutputService } from '../structured/structured-output.service';
import { HydeRerankService } from './hyde-rerank.service';
import { RagService } from './rag.service';

afterEach(() => vi.unstubAllEnvs());

describe('knowledge retrieval through a real local gateway', () => {
  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const)('uses the chosen tenant model for HyDE and reranking over %s', async (protocol) => {
    const nonce = `document-${randomUUID()}`;
    const requests: any[] = [];
    const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
    const server = createServer(async (req, res) => {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      requests.push(body);
      const tool = body.tools[0];
      const schema = tool.input_schema ?? tool.parameters ?? tool.function?.parameters;
      const name = tool.name ?? tool.function?.name;
      const output = schema.properties.passage
        ? { passage: 'A detailed hypothetical passage describing the brand information being requested.' }
        : { scores: [2, 9] };
      const call = { id: `call-${requests.length}`, name, input: output };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (protocol === 'anthropic_messages') {
        res.end([
          { type: 'message_start', message: { usage: { input_tokens: 40 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', ...call } },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
          { type: 'message_stop' },
        ].map(frame).join(''));
      } else if (protocol === 'openai_responses') {
        res.end(frame({ type: 'response.completed', response: {
          status: 'completed',
          output: [{ type: 'function_call', id: call.id, call_id: call.id, name, arguments: JSON.stringify(output) }],
          usage: { input_tokens: 40, output_tokens: 20 },
        } }));
      } else {
        res.end(frame({ choices: [{ delta: { tool_calls: [{
          index: 0, id: call.id, type: 'function', function: { name, arguments: JSON.stringify(output) },
        }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 40, completion_tokens: 20 } }) + 'data: [DONE]\n\n');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const connection = {
      id: 'selected-connection', tenantId: 'tenant-a', name: 'Local-only provider', source: 'custom', protocol,
      baseUrl: `${origin}/v1`, encryptedApiKey: null, defaultModel: 'selected-model', enabled: true,
      models: [{ id: 'selected-model', capabilities: { toolCalling: true, contextWindowTokens: 16000, maxOutputTokens: 512 } }],
    };
    const prisma = {
      tenantModelConnection: { findFirst: vi.fn(async ({ where }: any) =>
        where.id === connection.id && where.tenantId === connection.tenantId ? connection : null) },
      knowledgeChunk: {
        findFirst: vi.fn().mockResolvedValue({ id: 'indexed' }),
        findMany: vi.fn().mockResolvedValue([
          { id: 'less-relevant', docId: 'doc', text: 'A less relevant document.', embedding: [1], ordinal: 0, doc: { title: 'Doc', tags: [] } },
          { id: 'more-relevant', docId: 'doc', text: nonce, embedding: [1], ordinal: 1, doc: { title: 'Doc', tags: [] } },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
    };
    const embedding = { embed: vi.fn().mockResolvedValue([1]), cosineSimilarity: vi.fn().mockReturnValue(0.5) };
    const http = new GatewayHttpService();
    const transport = new GatewayLlmTransport(http);
    const gateway = new ModelGatewayService(prisma as any, new GatewaySecretsService(), http, transport);
    const accounting = { record: vi.fn() };
    const structured = new StructuredOutputService(accounting as any, gateway, transport);
    const legacy = vi.fn().mockRejectedValue(new Error('Legacy provider must never be called'));
    (structured as any).client = { messages: { create: legacy } };
    const rag = new RagService(prisma as any, embedding as any);
    const hyde = new HydeRerankService(rag, accounting as any, structured);
    (hyde as any).client = { messages: { create: legacy } };
    const tool = new KnowledgeSearchTool(rag, hyde);
    try {
      const result = await tool.execute({ query: 'brand details', top_k: 1 }, {
        tenantId: 'tenant-a', userId: 'user-a', modelConnectionId: connection.id, modelId: connection.defaultModel,
        signal: new AbortController().signal,
      });
      expect(result.output).toMatchObject({ retrievalMode: 'hyde+rerank', count: 1, results: [{ text: nonce }] });
      expect(requests).toHaveLength(2);
      for (const body of requests) expect(body.model).toBe(connection.defaultModel);
      expect(accounting.record).toHaveBeenCalledTimes(2);
      for (const [call] of accounting.record.mock.calls) expect(call).toMatchObject({ tenantId: 'tenant-a', userId: 'user-a', model: connection.defaultModel });
      expect(prisma.knowledgeChunk.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant-a', doc: { tenantId: 'tenant-a', status: 'ready' } } }));
      expect(legacy).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
