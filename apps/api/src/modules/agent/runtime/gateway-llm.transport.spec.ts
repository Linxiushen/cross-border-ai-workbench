import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { GatewayUpstreamHttpError } from '../../model-gateway/gateway-upstream.error';
import { GatewayLlmTransport, GatewayMessage, GatewayTarget, gatewayAssistantMessage, gatewayMessages, readGatewaySse } from './gateway-llm.transport';

const key = 'test-upstream-secret';
const signal = () => new AbortController().signal;
const frame = (event: unknown, crlf = false) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}${crlf ? '\r\n\r\n' : '\n\n'}`;
const toolDefinition = { name: 'lookup', description: 'Look up a fact', input_schema: { type: 'object' as const, properties: { query: { type: 'string' } } } };

describe('GatewayLlmTransport over real HTTP', () => {
  let server: Server;
  let origin: string;
  let target: GatewayTarget;
  let handler: (req: IncomingMessage, res: ServerResponse, body: any) => void;
  let requestBody: any;
  let requestHeaders: any;
  let requestPath: string | undefined;
  const transport = new GatewayLlmTransport(new GatewayHttpService());
  const messages: GatewayMessage[] = [{ role: 'user', content: '你好' }];

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(Buffer.from(part));
      requestBody = JSON.parse(Buffer.concat(chunks).toString());
      requestHeaders = req.headers;
      requestPath = req.url;
      handler(req, res, requestBody);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    target = { id: 'connection-1', name: 'Gateway', protocol: 'openai_chat_completions', baseUrl: `${origin}/v1`, apiKey: key, modelId: 'model-a' };
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

  const open = () => vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
  const send = (res: ServerResponse, data: string) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(data); };

  it('streams UTF-8 text from CRLF frames and records usage-only OpenAI chunks', async () => {
    open();
    handler = (_req, res) => {
      const bytes = Buffer.from(': keepalive\r\n\r\n' + frame({ choices: [{ delta: { content: '你好，世界 🌍' }, finish_reason: null }] }, true) +
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }, true) + frame({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } }, true) + frame('[DONE]', true));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let offset = 0;
      const write = () => {
        if (offset >= bytes.length) { res.end(); return; }
        res.write(bytes.subarray(offset, offset + 7)); offset += 7; setImmediate(write);
      };
      write();
    };
    const deltas: string[] = [];
    const result = await transport.complete(target, 'system', messages, [], signal(), (text) => deltas.push(text));
    expect(result).toMatchObject({ text: '你好，世界 🌍', tokensIn: 12, tokensOut: 7, truncated: false });
    expect(deltas.join('')).toBe(result.text);
    expect(requestPath).toBe('/v1/chat/completions');
    expect(requestHeaders.authorization).toBe(`Bearer ${key}`);
    expect(requestBody.messages[0]).toEqual({ role: 'system', content: 'system' });
  });

  it('reassembles interleaved tool call names and JSON argument fragments by index', async () => {
    open();
    handler = (_req, res) => send(res, [
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'call-a', function: { name: 'look', arguments: '{"que' } },
        { index: 1, id: 'call-b', function: { name: 'lookup', arguments: '{"query":' } },
      ] } }] },
      { choices: [{ delta: { tool_calls: [
        { index: 1, function: { arguments: '"第二个"}' } },
        { index: 0, function: { name: 'up', arguments: 'ry":"第一个"}' } },
      ] }, finish_reason: 'tool_calls' }] },
    ].map((event) => frame(event)).join('') + frame('[DONE]'));
    const result = await transport.complete(target, 'system', messages, [toolDefinition], signal(), () => {});
    expect(result.toolCalls).toEqual([
      { id: 'call-a', name: 'lookup', arguments: '{"query":"第一个"}' },
      { id: 'call-b', name: 'lookup', arguments: '{"query":"第二个"}' },
    ]);
    expect(requestBody.tools[0]).toMatchObject({ type: 'function', function: { name: 'lookup', parameters: toolDefinition.input_schema } });
  });

  it('uses the selected model output/reasoning settings and requires capable OpenRouter routes for tools', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + frame('[DONE]'));
    await transport.complete({ ...target, source: 'openrouter', capabilities: { contextWindowTokens: 8192, maxOutputTokens: 512, outputTokenParameter: 'max_completion_tokens', reasoningEffort: 'low' } }, 'system', messages, [toolDefinition], signal(), () => {});
    expect(requestBody).toMatchObject({ max_completion_tokens: 512, reasoning: { effort: 'low' }, provider: { require_parameters: true } });
    expect(requestBody).not.toHaveProperty('max_tokens');
    expect(requestBody).not.toHaveProperty('temperature');
    expect(requestBody).not.toHaveProperty('reasoning_effort');
  });

  it('rejects explicitly unsupported tools/images before making a provider request', async () => {
    open();
    let visited = 0;
    handler = (_req, res) => { visited++; send(res, frame('[DONE]')); };
    await expect(transport.complete({ ...target, capabilities: { toolCalling: false } }, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/不支持工具调用/);
    await expect(transport.complete({ ...target, capabilities: { vision: false } }, 'system', [{ role: 'user', content: '看图', images: ['https://image.example.test/a.png'] }], [], signal(), () => {})).rejects.toThrow(/不支持图片输入/);
    expect(visited).toBe(0);
  });

  it('preserves ordered OpenRouter reasoning signature chunks privately for tool continuation', async () => {
    open();
    const details = [
      { type: 'reasoning.text', index: 0, text: 'private reasoning chunk', format: 'provider-format' },
      { type: 'reasoning.encrypted', index: 1, data: 'opaque-signature', id: 'reasoning-id' },
    ];
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { reasoning: 'private reasoning', reasoning_details: [details[0]] } }] }) +
      frame({ choices: [{ delta: { reasoning_details: [details[1]], tool_calls: [{ index: 0, id: 'call-signed', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) + frame('[DONE]'));
    const visible: string[] = [];
    const result = await transport.complete({ ...target, source: 'openrouter' }, 'system', messages, [toolDefinition], signal(), (delta) => visible.push(delta));
    expect(visible).toEqual([]);
    expect(result.reasoningDetails).toEqual(details);
    expect(gatewayMessages('openai_chat_completions', [{ role: 'assistant', content: result.text, toolCalls: result.toolCalls, reasoningContent: result.reasoningContent, reasoningDetails: result.reasoningDetails }])[0]).toMatchObject({ reasoning_content: 'private reasoning', reasoning_details: details });
  });

  it('accepts Anthropic text/tool fragments and message usage', async () => {
    open();
    handler = (_req, res) => send(res, [
      { type: 'message_start', message: { usage: { input_tokens: 17, cache_creation_input_tokens: 21, cache_read_input_tokens: 48, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '正在查询' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool-a', name: 'lookup', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"query":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"你好"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ].map((event) => frame(event, true)).join(''));
    const result = await transport.complete({ ...target, protocol: 'anthropic_messages' }, 'system', messages, [toolDefinition], signal(), () => {});
    expect(result).toMatchObject({ text: '正在查询', tokensIn: 86, tokensOut: 9, toolCalls: [{ id: 'tool-a', name: 'lookup', arguments: '{"query":"你好"}' }] });
    expect(requestPath).toBe('/v1/messages');
    expect(requestHeaders['x-api-key']).toBe(key);
    expect(requestHeaders.authorization).toBeUndefined();
    expect(requestBody.tools[0]).toMatchObject({ name: 'lookup', input_schema: toolDefinition.input_schema });
  });

  it('replays Anthropic thinking, opaque signatures and content order through a real two-request tool continuation', async () => {
    open();
    handler = (_req, res) => send(res, [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'private-' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'analysis' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque-' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signature' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'encrypted-block' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: 'Before tool' } },
      { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'tool-signed', name: 'lookup', input: {} } },
      { type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"query":"one"}' } },
      { type: 'content_block_start', index: 4, content_block: { type: 'text', text: 'After tool' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ].map((event) => frame(event)).join(''));
    const visible: string[] = [];
    const anthropic = { ...target, protocol: 'anthropic_messages' as const };
    const first = await transport.complete(anthropic, 'system', messages, [toolDefinition], signal(), (delta) => visible.push(delta));
    expect(visible.join('')).toBe('Before toolAfter tool');
    expect(first.text).not.toContain('private-analysis');
    const expected = [
      { type: 'thinking', thinking: 'private-analysis', signature: 'opaque-signature' },
      { type: 'redacted_thinking', data: 'encrypted-block' },
      { type: 'text', text: 'Before tool' },
      { type: 'tool_use', id: 'tool-signed', name: 'lookup', input: { query: 'one' } },
      { type: 'text', text: 'After tool' },
    ];
    expect((first as any).anthropicOutput).toEqual(expected);
    handler = (_req, res) => send(res, frame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Done' } }) + frame({ type: 'message_stop' }));
    await transport.complete(anthropic, 'system', [...messages, gatewayAssistantMessage(first), { role: 'tool', toolCallId: 'tool-signed', content: '{"value":42}' }], [toolDefinition], signal(), () => {});
    expect(requestBody.messages[1]).toEqual({ role: 'assistant', content: expected });
    expect(requestBody.messages[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-signed', content: '{"value":42}' }] });
  });

  it.each([
    [401, /鉴权/], [403, /模型开通.*业务空间.*免费额度/], [429, /限流或配额/], [400, /参数或接口协议/], [503, /上游服务暂时故障/],
  ])('reports typed HTTP %s errors without echoing upstream secrets, reading bodies or retrying', async (status, detail) => {
    open();
    const attempt = vi.fn((_req, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `invalid ${key}` })); });
    handler = attempt;
    let error: Error | undefined;
    try { await transport.complete(target, 'system', messages, [], signal(), () => {}); } catch (caught) { error = caught as Error; }
    expect(error).toBeInstanceOf(GatewayUpstreamHttpError);
    expect((error as GatewayUpstreamHttpError).status).toBe(status);
    expect(error?.message).toContain(`HTTP ${status}`);
    expect(error?.message).toMatch(detail);
    expect(error?.message).not.toContain(key);
    expect(attempt).toHaveBeenCalledOnce();
  });

  it('rejects upstream error events without reflecting their error text', async () => {
    open();
    handler = (_req, res) => send(res, frame({ error: { message: key } }));
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow('模型网关报告生成失败');
  });

  it('rejects a clean EOF without any protocol completion marker', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'partial' } }] }));
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/流意外结束/);
  });

  it('rejects a socket disconnect in the middle of a streamed reply', async () => {
    open();
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frame({ choices: [{ delta: { content: 'partial' } }] }));
      setTimeout(() => res.destroy(), 10);
    };
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow();
  });

  it('aborts an active response when cancellation follows the first delta', async () => {
    open();
    handler = (_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(frame({ choices: [{ delta: { content: 'first' } }] })); };
    const controller = new AbortController();
    await expect(transport.complete(target, 'system', messages, [], controller.signal, () => controller.abort())).rejects.toThrow();
  });

  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const)('closes an upstream %s connection immediately after its terminal event', async (protocol) => {
    open();
    const closed = vi.fn();
    handler = (_req, res) => {
      res.once('close', closed);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const payload = protocol === 'anthropic_messages'
        ? frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } }) + frame({ type: 'message_stop' })
        : protocol === 'openai_responses'
          ? frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } })
          : frame({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + frame('[DONE]');
      res.write(payload); // Deliberately leave the server response open.
    };
    expect((await transport.complete({ ...target, protocol }, 'system', messages, [], signal(), () => {})).text).toBe('OK');
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it('closes a still-open upstream connection when an SSE event cannot be parsed', async () => {
    open();
    const closed = vi.fn();
    handler = (_req, res) => {
      res.once('close', closed);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {invalid-json}\n\n');
    };
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/无效的流式数据/);
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it('rejects a non-SSE success response', async () => {
    open();
    handler = (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); };
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/未返回 SSE/);
  });

  it('reports truncation and refuses invalid tool argument JSON', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }] }) + frame('[DONE]'));
    expect((await transport.complete(target, 'system', messages, [], signal(), () => {})).truncated).toBe(true);
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'lookup', arguments: '{oops' } }] }, finish_reason: 'tool_calls' }] }) + frame('[DONE]'));
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/有效 JSON/);
  });

  it.each([
    ['missing model finish reason', null],
    ['upstream resource exhaustion', 'insufficient_system_resource'],
  ])('rejects a Chat tool turn with %s even when its JSON is complete', async (_label, finishReason) => {
    open();
    const call = { index: 0, id: 'call', function: { name: 'lookup', arguments: '{}' } };
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { tool_calls: [call] }, finish_reason: finishReason }] }) + frame('[DONE]'));
    await expect(transport.complete(target, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/结束/);
  });

  it('rejects a tool introduced after the Chat choice has finished, while still accepting usage-only chunks', async () => {
    open();
    const call = { index: 0, id: 'call', function: { name: 'lookup', arguments: '{}' } };
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }) +
      frame({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }) + frame('[DONE]'));
    await expect(transport.complete(target, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/结束/);
  });

  it('accepts a text-only compatible Chat stream terminated by DONE', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'Done.' } }] }) + frame('[DONE]'));
    expect((await transport.complete(target, 'system', messages, [], signal(), () => {})).text).toBe('Done.');
  });

  it.each(['openai_chat_completions', 'openai_responses', 'anthropic_messages'] as const)(
    'preserves usage and drops all proposed actions when a %s tool call reaches its token limit mid-JSON', async (protocol) => {
      open();
      const events = protocol === 'openai_responses' ? [
        { type: 'response.incomplete', response: { status: 'incomplete', usage: { output_tokens: 11 },
          output: [{ type: 'function_call', id: 'i', call_id: 'call', name: 'lookup', arguments: '{', status: 'incomplete' }] } },
      ] : protocol === 'anthropic_messages' ? [
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'lookup', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 11 } }, { type: 'message_stop' },
      ] : [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'lookup', arguments: '{' } }] }, finish_reason: 'length' }] },
        { choices: [], usage: { completion_tokens: 11 } }, '[DONE]',
      ];
      handler = (_req, res) => send(res, events.map((event) => frame(event)).join(''));
      const result = await transport.complete({ ...target, protocol }, 'system', messages, [toolDefinition], signal(), () => {});
      expect(result).toEqual({ text: '', tokensIn: 0, tokensOut: 11, truncated: true, toolCalls: [] });
    });

  it.each(['openai_chat_completions', 'openai_responses'] as const)(
    'orders interleaved %s tools by model index when the second tool reaches the client first', async (protocol) => {
      open();
      const calls = [1, 0].map((index) => ({ index, id: `call-${index}`, function: { name: 'lookup', arguments: '{}' } }));
      const events = protocol === 'openai_responses' ? [
        ...calls.map((call) => ({ type: 'response.output_item.added', output_index: call.index,
          item: { type: 'function_call', id: `item-${call.index}`, call_id: call.id, ...call.function } })),
        { type: 'response.completed', response: { status: 'completed' } },
      ] : [...calls.map((call) => ({ choices: [{ delta: { tool_calls: [call] } }] })), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }];
      handler = (_req, res) => send(res, events.map((event) => frame(event)).join(''));
      const result = await transport.complete({ ...target, protocol }, 'system', messages, [toolDefinition], signal(), () => {});
      expect(result.toolCalls.map((call) => call.id)).toEqual(['call-0', 'call-1']);
    });

  it('streams Responses tools by output item while preserving call_id for the next turn', async () => {
    open();
    handler = (_req, res) => send(res, [
      { type: 'response.created', response: { id: 'resp-1' } },
      { type: 'response.output_item.added', output_index: 0, item: { id: 'fc-item-a', call_id: 'call-a', type: 'function_call', name: 'lookup', arguments: '' } },
      { type: 'response.output_item.added', output_index: 1, item: { id: 'fc-item-b', call_id: 'call-b', type: 'function_call', name: 'lookup', arguments: '' } },
      { type: 'response.function_call_arguments.delta', item_id: 'fc-item-b', delta: '{"query":"B"}' },
      { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'fc-item-a', delta: '{"query":' },
      { type: 'response.function_call_arguments.delta', item_id: 'fc-item-a', delta: '"A"}' },
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 21, output_tokens: 11 } } },
    ].map((e) => frame(e)).join(''));
    const result = await transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [toolDefinition], signal(), () => {});
    expect(result.toolCalls).toEqual([
      { id: 'call-a', itemId: 'fc-item-a', name: 'lookup', arguments: '{"query":"A"}' },
      { id: 'call-b', itemId: 'fc-item-b', name: 'lookup', arguments: '{"query":"B"}' },
    ]);
    expect(result).toMatchObject({ tokensIn: 21, tokensOut: 11, truncated: false });
    expect(requestPath).toBe('/v1/responses');
    expect(requestBody).toMatchObject({ instructions: 'system', stream: true, store: false });
    expect(requestBody.tools[0]).toMatchObject({ type: 'function', name: 'lookup', parameters: toolDefinition.input_schema });
    const next = gatewayMessages('openai_responses', [...messages, { role: 'assistant', content: '', toolCalls: result.toolCalls }, { role: 'tool', content: '{"fact":42}', toolCallId: result.toolCalls[0].id }]);
    expect(next[1]).toMatchObject({ type: 'function_call', id: 'fc-item-a', call_id: 'call-a' });
    expect(next.at(-1)).toEqual({ type: 'function_call_output', call_id: 'call-a', output: '{"fact":42}' });
  });

  it('emits Responses UTF-8 text once and recovers a final-only result', async () => {
    open();
    handler = (_req, res) => send(res, [
      { type: 'response.output_text.delta', delta: '你好' },
      { type: 'response.output_text.delta', delta: '，世界' },
      { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '你好，世界' }] }] } },
    ].map((e) => frame(e)).join(''));
    const emitted: string[] = [];
    const result = await transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), (s) => emitted.push(s));
    expect(result.text).toBe('你好，世界');
    expect(emitted.join('')).toBe(result.text);
    handler = (_req, res) => send(res, frame({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'final-only' }] }] } }));
    expect((await transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).text).toBe('final-only');
  });

  it('replays all opaque Responses items unchanged across consecutive tool calls', async () => {
    open();
    const selected = { ...target, protocol: 'openai_responses' as const, capabilities: { reasoningEffort: 'low' as const } };
    const firstOutput = [
      { type: 'reasoning', id: 'rs-first', encrypted_content: 'private-encrypted-first', signature: 'private-signature', vendor_private: { state: ['opaque', 7] }, content: [{ type: 'reasoning_text', text: 'private-reasoning-first' }], summary: [{ type: 'summary_text', text: 'private-summary-first' }] },
      { type: 'message', id: 'msg-first', role: 'assistant', status: 'completed', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking the source.', annotations: [] }] },
      { type: 'function_call', id: 'item-first', call_id: 'call-first', name: 'lookup', arguments: '{"query":"first"}', status: 'completed' },
    ];
    const secondOutput = [
      { type: 'reasoning', id: 'rs-second', encrypted_content: 'private-encrypted-second', summary: [] },
      { type: 'function_call', id: 'item-second', call_id: 'call-second', name: 'lookup', arguments: '{"query":"second"}', status: 'completed' },
    ];
    const replies = [firstOutput, secondOutput, [{ type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Verified answer.' }] }]];
    const received: any[] = [];
    handler = (_req, res, body) => {
      received.push(body);
      send(res, frame({ type: 'response.completed', response: { status: 'completed', output: replies[received.length - 1] } }));
    };
    const visible: string[] = [];
    const history: GatewayMessage[] = [...messages];
    const first = await transport.complete(selected, 'system', history, [toolDefinition], signal(), (delta) => visible.push(delta));
    history.push({ role: 'assistant', content: first.text, toolCalls: first.toolCalls, responsesOutput: first.responsesOutput }, { role: 'tool', toolCallId: 'call-first', content: '{"fact":"first"}' });
    const second = await transport.complete(selected, 'system', history, [toolDefinition], signal(), (delta) => visible.push(delta));
    history.push({ role: 'assistant', content: second.text, toolCalls: second.toolCalls, responsesOutput: second.responsesOutput }, { role: 'tool', toolCallId: 'call-second', content: '{"fact":"second"}' });
    await transport.complete(selected, 'system', history, [toolDefinition], signal(), (delta) => visible.push(delta));
    const firstResult = { type: 'function_call_output', call_id: 'call-first', output: '{"fact":"first"}' };
    expect(received[1].input.slice(1)).toEqual([...firstOutput, firstResult]);
    expect(received[2].input.slice(1)).toEqual([...firstOutput, firstResult, ...secondOutput, { type: 'function_call_output', call_id: 'call-second', output: '{"fact":"second"}' }]);
    expect(first.responsesOutput).toEqual(firstOutput);
    expect(visible.join('')).toBe('Checking the source.Verified answer.');
    expect(visible.join('')).not.toContain('private-');
    expect(received.every((body) => body.store === false && !body.previous_response_id)).toBe(true);
    expect(received.every((body) => body.reasoning.effort === 'low' && body.include.includes('reasoning.encrypted_content'))).toBe(true);
  });

  it('recovers ordered replay items from item.done when a compatible stream omits final output', async () => {
    open();
    const reasoning = { type: 'reasoning', id: 'rs-1', encrypted_content: 'opaque-reasoning', summary: [] };
    const message = { type: 'message', id: 'msg-1', phase: 'commentary', role: 'assistant', content: [{ type: 'output_text', text: 'Checking.' }] };
    const call = { type: 'function_call', id: 'item-1', call_id: 'call-1', name: 'lookup', arguments: '{}' };
    handler = (_req, res) => send(res, [
      { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs-1', summary: [] } },
      { type: 'response.output_item.done', output_index: 2, item: call },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.done', output_index: 1, item: message },
      { type: 'response.completed', response: { status: 'completed' } },
    ].map((e) => frame(e)).join(''));
    const result = await transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [toolDefinition], signal(), () => {});
    expect(result.responsesOutput).toEqual([reasoning, message, call]);
    expect(result.text).toBe('Checking.');
  });

  it('rejects a completed stream that omitted its pending reasoning context', async () => {
    open();
    handler = (_req, res) => send(res, [
      { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'rs-1', summary: [] } },
      { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'item-1', call_id: 'call-1', name: 'lookup', arguments: '{}' } },
      { type: 'response.completed', response: { status: 'completed' } },
    ].map((e) => frame(e)).join(''));
    await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/完整推理上下文/);
  });

  it.each(['missing-item', 'missing-signature', 'delta-only'])('rejects lossy Responses reasoning before tool continuation (%s)', async (mode) => {
    open();
    const reason = { type: 'reasoning', id: 'rs-signed', signature: 'private-signature', encrypted_content: 'private-encrypted', summary: [] };
    const call = { type: 'function_call', id: 'item-call', call_id: 'call-signed', name: 'lookup', arguments: '{}' };
    const events = mode === 'delta-only'
      ? [{ type: 'response.reasoning_text.delta', delta: 'private-thought' }]
      : [{ type: 'response.output_item.done', output_index: 0, item: reason }];
    handler = (_req, res) => send(res, [...events,
      { type: 'response.output_item.added', output_index: mode === 'delta-only' ? 0 : 1, item: call },
      { type: 'response.completed', response: { status: 'completed', output: mode === 'missing-signature' ? [{ type: 'reasoning', id: 'rs-signed', summary: [] }, call] : [call] } },
    ].map((event) => frame(event)).join(''));
    await expect(transport.complete({ ...target, protocol: 'openai_responses', capabilities: { reasoningEffort: 'low' } }, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/完整推理上下文/);
  });

  it('treats Responses incomplete as truncated and failed as an error without echoing secrets', async () => {
    open();
    handler = (_req, res) => send(res, frame({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 4, output_tokens: 9 } } }));
    expect(await transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).toMatchObject({ truncated: true, tokensIn: 4, tokensOut: 9 });
    handler = (_req, res) => send(res, frame({ type: 'response.failed', response: { status: 'failed', error: { message: key } } }));
    await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).rejects.toThrow(/报告生成失败/);
  });

  it('rejects a Responses bare DONE and mismatched output item identifiers', async () => {
    open();
    handler = (_req, res) => send(res, frame('[DONE]'));
    await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).rejects.toThrow(/流意外结束/);
    handler = (_req, res) => send(res, [
      { type: 'response.output_item.added', output_index: 0, item: { id: 'fc-item', call_id: 'call-a', type: 'function_call', name: 'lookup', arguments: '{}' } },
      { type: 'response.output_item.done', output_index: 0, item: { id: 'fc-item', call_id: 'different-call', type: 'function_call', name: 'lookup', arguments: '{}' } },
    ].map((e) => frame(e)).join(''));
    await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).rejects.toThrow(/标识发生变化/);
  });

  it.each(['missing-call', 'unfinished-call', 'cancelled-response', 'missing-arguments'] as const)(
    'rejects a proposed tool when Responses terminal data does not confirm it (%s)', async (mode) => {
      open();
      const call = { type: 'function_call', id: 'item', call_id: 'call', name: 'lookup', arguments: '{}' };
      const final = mode === 'missing-call' ? [] : [{
        ...call, arguments: mode === 'missing-arguments' ? '' : '{}', status: mode === 'unfinished-call' ? 'in_progress' : 'completed',
      }];
      handler = (_req, res) => send(res, frame({ type: 'response.output_item.added', output_index: 0, item: call }) +
        frame({ type: 'response.completed', response: { status: mode === 'cancelled-response' ? 'cancelled' : 'completed', output: final } }));
      await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [toolDefinition], signal(), () => {}))
        .rejects.toThrow(/未完成|不完整/);
    });

  it('keeps compatible reasoning private and replays it only in model history', async () => {
    open();
    handler = (_req, res) => send(res, [
      { choices: [{ delta: { reasoning_content: 'private-chain' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-a', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
    ].map((e) => frame(e)).join('') + frame('[DONE]'));
    const deltas: string[] = [];
    const result = await transport.complete(target, 'system', messages, [toolDefinition], signal(), (text) => deltas.push(text));
    expect(result.reasoningContent).toBe('private-chain');
    expect(deltas.join('')).not.toContain('private-chain');
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'public answer' }, finish_reason: 'stop' }] }) + frame('[DONE]'));
    await transport.complete(target, 'system', [...messages, { role: 'assistant', content: result.text, toolCalls: result.toolCalls, reasoningContent: result.reasoningContent }, { role: 'tool', content: '{}', toolCallId: 'call-a' }], [toolDefinition], signal(), () => {});
    expect(requestBody.messages[2].reasoning_content).toBe('private-chain');
    expect(requestBody.messages[1]).not.toHaveProperty('reasoning_content');
  });

  it('explicitly disables DeepSeek thinking so restored chat history needs no private chain', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] }) + frame('[DONE]'));
    await transport.complete({ ...target, source: 'deepseek' }, 'system', messages, [toolDefinition], signal(), () => {});
    expect(requestBody.thinking).toEqual({ type: 'disabled' });
    await transport.complete(target, 'system', messages, [toolDefinition], signal(), () => {});
    expect(requestBody).not.toHaveProperty('thinking');
  });

  it('surfaces refusal text and rejects content-filtered or empty chat completions', async () => {
    open();
    handler = (_req, res) => send(res, frame({ choices: [{ delta: { refusal: 'Unable to help with that request.' }, finish_reason: 'stop' }] }) + frame('[DONE]'));
    expect((await transport.complete(target, 'system', messages, [], signal(), () => {})).text).toBe('Unable to help with that request.');
    handler = (_req, res) => send(res, frame({ choices: [{ delta: {}, finish_reason: 'content_filter' }] }) + frame('[DONE]'));
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/内容限制/);
    handler = (_req, res) => send(res, frame('[DONE]'));
    await expect(transport.complete(target, 'system', messages, [], signal(), () => {})).rejects.toThrow(/未返回可用文字/);
  });

  it('does not dispatch an unfinished Anthropic tool call after a generic SSE sentinel', async () => {
    open();
    handler = (_req, res) => send(res, frame({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'lookup', input: {} } }) + frame('[DONE]'));
    await expect(transport.complete({ ...target, protocol: 'anthropic_messages' }, 'system', messages, [toolDefinition], signal(), () => {})).rejects.toThrow(/意外结束/);
  });

  it('never reports empty Anthropic or Responses output as a successful answer', async () => {
    open();
    handler = (_req, res) => send(res, frame({ type: 'message_stop' }));
    await expect(transport.complete({ ...target, protocol: 'anthropic_messages' }, 'system', messages, [], signal(), () => {})).rejects.toThrow(/未返回可用文字/);
    handler = (_req, res) => send(res, frame({ type: 'response.completed', response: { status: 'completed', output: [] } }));
    await expect(transport.complete({ ...target, protocol: 'openai_responses' }, 'system', messages, [], signal(), () => {})).rejects.toThrow(/未返回可用文字/);
  });
});

describe('gateway protocol conversion', () => {
  const messages: GatewayMessage[] = [
    { role: 'user', content: 'look' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'lookup', arguments: '{"query":"a"}' }, { id: 'b', name: 'lookup', arguments: '{"query":"b"}' }] },
    { role: 'tool', content: '{"result":"a"}', toolCallId: 'a' },
    { role: 'tool', content: '{"result":"b"}', toolCallId: 'b' },
  ];
  it('preserves OpenAI tool result identifiers', () => {
    const result = gatewayMessages('openai_chat_completions', messages);
    expect(result[1].tool_calls[1]).toMatchObject({ id: 'b', function: { arguments: '{"query":"b"}' } });
    expect(result.slice(2)).toEqual([{ role: 'tool', content: '{"result":"a"}', tool_call_id: 'a' }, { role: 'tool', content: '{"result":"b"}', tool_call_id: 'b' }]);
  });
  it('merges parallel Anthropic tool results into one user message', () => {
    const result = gatewayMessages('anthropic_messages', messages);
    expect(result).toHaveLength(3);
    expect(result[1].content[0]).toMatchObject({ type: 'tool_use', id: 'a', input: { query: 'a' } });
    expect(result[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '{"result":"a"}' }, { type: 'tool_result', tool_use_id: 'b', content: '{"result":"b"}' }] });
  });
  it('decodes UTF-8 split at every byte, multiline data, comments and final unterminated frames', async () => {
    const bytes = new TextEncoder().encode(': comment\r\n\r\ndata: 你好\r\ndata: 世界\r\n\r\ndata: final');
    const body = new ReadableStream<Uint8Array>({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
    const decoded: string[] = [];
    for await (const item of readGatewaySse(body, signal())) decoded.push(item);
    expect(decoded).toEqual(['你好\n世界', 'final']);
  });

  it('does not deliver buffered frames after a consumer cancels between events', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new TextEncoder().encode('data: first\n\ndata: second\n\n')); },
      cancel,
    });
    const events = readGatewaySse(body, controller.signal);
    expect(await events.next()).toEqual({ done: false, value: 'first' });
    const reason = new Error('Stopped between buffered events');
    controller.abort(reason);
    try {
      await expect(events.next()).rejects.toBe(reason);
    } finally {
      await events.return(undefined);
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const)('never reports success after the consumer cancels from the last %s delta', async (protocol) => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const payload = protocol === 'anthropic_messages'
      ? frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'first' } }) + frame({ type: 'message_stop' })
      : protocol === 'openai_responses'
        ? frame({ type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'first' }] }] } })
        : frame({ choices: [{ delta: { content: 'first' }, finish_reason: 'stop' }] }) + frame('[DONE]');
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(encoder.encode(payload)); }, cancel });
    const http: any = { request: vi.fn().mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/event-stream' } })) };
    const transport = new GatewayLlmTransport(http);
    const reason = new Error('Cancelled from the final visible delta');
    await expect(transport.complete({ id: 'c', name: 'fixture', protocol, baseUrl: 'https://fixture.example/v1', modelId: 'fixture' }, 'system', [], [], controller.signal, () => controller.abort(reason))).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it.each([401, 200])('preserves a controlled protocol error if disposing an HTTP %s body also fails', async (status) => {
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error('unsafe upstream disposal detail')); } });
    const http: any = { request: vi.fn().mockResolvedValue(new Response(body, { status, headers: { 'content-type': 'application/json' } })) };
    const transport = new GatewayLlmTransport(http);
    await expect(transport.complete({ id: 'c', name: 'fixture', protocol: 'openai_chat_completions', baseUrl: 'https://fixture.example/v1', modelId: 'fixture' }, 'system', [], [], signal(), () => {}))
      .rejects.toThrow(status === 401 ? /HTTP 401.*鉴权/ : /未返回 SSE/);
  });
});
