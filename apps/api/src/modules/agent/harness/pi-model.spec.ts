import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeAll, expect, it, vi } from 'vitest';
import { createPiModel } from './pi-model';
import { defineHarnessTool, runToolSession } from './tool-session';

const model = { api: 'fixture', provider: 'fixture', id: 'model' };
const messages = [{ role: 'user' as const, content: 'Calculate the total' }];
const tool = defineHarnessTool({
  name: 'order_total', description: 'Returns the current order total',
  inputSchema: { type: 'object', properties: {} }, effect: 'read', parseArgs: () => ({}),
  execute: () => 'verified-total-31',
});

it.each(['error', 'length', 'pending', 'deferred', 'aborted'])('discards partial Pi tool calls after %s', async (reason) => {
  const completeSimple = vi.fn().mockResolvedValue({
    role: 'assistant', stopReason: reason, errorMessage: 'sensitive provider error',
    content: [{ type: 'toolCall', id: 'call', name: tool.name, arguments: {} }],
  });
  await expect(runToolSession({ model: createPiModel({ model, completeSimple }), messages, tools: [tool] }))
    .rejects.toThrow('Pi model turn did not complete');
  expect(completeSimple).toHaveBeenCalledTimes(1);
});

it('rejects malformed Pi arguments instead of executing its partial object', async () => {
  const completeSimple = vi.fn().mockResolvedValue({
    role: 'assistant', stopReason: 'toolUse',
    content: [{ type: 'toolCall', id: 'call', name: tool.name, arguments: {}, argumentsError: 'private partial input' }],
  });
  await expect(runToolSession({ model: createPiModel({ model, completeSimple }), messages, tools: [tool] })).rejects.toThrow('Invalid Pi tool turn');
});

function anthropicStream(first: boolean): string {
  const event = (type: string, data: object) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n';
  const start = event('message_start', { message: {
    id: 'reply', type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null,
    usage: { input_tokens: 5, output_tokens: 0 },
  } });
  const block = (index: number, content: object, deltas: object[]) =>
    event('content_block_start', { index, content_block: content })
    + deltas.map(delta => event('content_block_delta', { index, delta })).join('')
    + event('content_block_stop', { index });
  return start + (first
    ? block(0, { type: 'thinking', thinking: '' }, [
        { type: 'thinking_delta', thinking: 'private-fixture-thought' },
        { type: 'signature_delta', signature: 'opaque-fixture-signature' },
      ]) + block(1, { type: 'tool_use', id: 'tool_123', name: tool.name, input: {} }, [{ type: 'input_json_delta', partial_json: '{}' }])
    : block(0, { type: 'text', text: '' }, [{ type: 'text_delta', text: '31 orders' }]))
    + event('message_delta', { delta: { stop_reason: first ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })
    + event('message_stop', {});
}

function openaiStream(first: boolean): string {
  const delta = first
    ? { role: 'assistant', tool_calls: [{ index: 0, id: 'tool_123', type: 'function', function: { name: tool.name, arguments: '{}' } }] }
    : { role: 'assistant', content: '31 orders' };
  const frame = { id: 'reply', object: 'chat.completion.chunk', created: 1, model: 'fixture',
    choices: [{ index: 0, delta, finish_reason: first ? 'tool_calls' : 'stop' }] };
  return 'data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n';
}

// Point to the installed optional ESM entry (@earendil-works/pi-ai/compat), resolved by the test host.
const sdkUrl = process.env.PI_TEST_SDK_URL;
const loadSdk = (url: string) => import(/* @vite-ignore */ url);
let sdk: Awaited<ReturnType<typeof loadSdk>>;
beforeAll(async () => {
  // Loading the optional SDK's model catalog on a cold filesystem is fixture setup, not request latency.
  if (sdkUrl) sdk = await loadSdk(sdkUrl);
}, 180_000);
it.skipIf(!sdkUrl).each(['openai-completions', 'anthropic-messages'] as const)(
  'runs two turns over %s with the installed Pi SDK', async (api) => {
    const anthropic = api === 'anthropic-messages';
    const bodies: any[] = [];
    const paths: string[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      paths.push(request.url!.split('?')[0]);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end((anthropic ? anthropicStream : openaiStream)(bodies.length === 1));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const base = sdk.getModel(anthropic ? 'anthropic' : 'openai', anthropic ? 'claude-sonnet-4-5' : 'gpt-4o-mini');
      const provider = createPiModel({
        model: { ...base, api, baseUrl: anthropic ? origin : origin + '/v1' },
        completeSimple: sdk.completeSimple, options: { apiKey: 'fixture-key', maxRetries: 0 }, systemPrompt: 'Use the order tool.',
      });
      const result = await runToolSession({ model: provider, tools: [tool], messages, maxSteps: 2, signal: AbortSignal.timeout(10_000) });
      expect(result).toMatchObject({ kind: 'finished', text: '31 orders' });
      expect(paths).toEqual(Array(2).fill(anthropic ? '/v1/messages' : '/v1/chat/completions'));
      expect(bodies[0].tools).toHaveLength(1);
      const followup = JSON.stringify(bodies[1]);
      expect(followup).toContain('verified-total-31');
      if (anthropic) {
        expect(followup).toContain('private-fixture-thought');
        expect(followup).toContain('opaque-fixture-signature');
      }
      expect(JSON.stringify(result)).not.toMatch(/fixture-key|opaque-fixture-signature|private-fixture-thought/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }, 15_000,
);
