import { getEventListeners } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { gatewayFixtureFrames } from '../../model-gateway/gateway-sse.fixture';
import { createGatewayHarnessModel } from '../runtime/gateway-harness-model';
import { GatewayLlmTransport } from '../runtime/gateway-llm.transport';
import { HarnessBudget } from './budget';
import type { HarnessEvent } from './lifecycle';
import {
  defineHarnessTool, runToolSession, type HarnessMessage, type HarnessModel,
  type HarnessSessionOptions, type HarnessToolCall,
} from './tool-session';

const messages: HarnessMessage[] = [{ role: 'user', content: 'Inspect the selected canvas' }];
const inputSchema = { type: 'object', properties: { node: { type: 'string' } }, required: ['node'] } as const;
function parseArgs(value: unknown): { node: string } {
  if (typeof value !== 'object' || !value || !('node' in value) || typeof value.node !== 'string') throw new Error('parser details');
  return { node: value.node.trim() };
}
function register(effect: 'read' | 'write' = 'read', output: unknown = 'ready') {
  const execute = vi.fn(async (args: { node: string }) => { expect(args.node).toBe('x'); return output; });
  const tool = defineHarnessTool({ name: 'inspect', description: 'Inspect node', inputSchema, effect, parseArgs, execute });
  return { tool, execute };
}
const call = (id: string, name = 'inspect', args = '{"node":" x "}'): HarnessToolCall => ({ id, name, arguments: args });
const modelCalling = (...calls: HarnessToolCall[]): HarnessModel => ({ step }) =>
  step === 0 ? { text: '', toolCalls: calls } : { text: 'done' };
const outputs = (transcript: readonly HarnessMessage[]) => transcript.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
afterEach(() => vi.unstubAllEnvs());

describe('portable tool session', () => {
  it('pairs each tool parser with its typed executor and feeds only the public contract to models', async () => {
    const { tool, execute } = register();
    const double = defineHarnessTool({ name: 'double', description: '', effect: 'read', inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      parseArgs(value) {
        if (!value || typeof value !== 'object' || !('n' in value) || typeof value.n !== 'number') throw new Error();
        return value.n;
      }, execute: n => n * 2 });
    const model: HarnessModel = input => {
      expect(Object.keys(input.tools[0]).sort()).toEqual(['description', 'inputSchema', 'name']);
      return modelCalling(call('one'), call('two', 'double', '{"n":4}'))(input);
    };
    const result = await runToolSession({ model, tools: [tool, double], messages });
    expect(outputs(result.transcript)).toEqual([{ ok: true, value: 'ready' }, { ok: true, value: 8 }]);
    expect(execute).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ kind: 'finished', text: 'done' });
  });
  it('checks each call independently and keeps parser exceptions out of model observations', async () => {
    const { tool, execute } = register();
    const result = await runToolSession({ model: modelCalling(call('bad-json', 'inspect', '{'), call('scalar', 'inspect', '1'),
      call('bad-type', 'inspect', '{"node":8}'), call('missing', 'absent'), call('valid')), tools: [tool], messages });
    expect(outputs(result.transcript)).toEqual([
      ...['invalid_arguments', 'invalid_arguments', 'invalid_arguments', 'unknown_tool'].map(error => ({ ok: false, error })),
      { ok: true, value: 'ready' },
    ]);
    expect(execute).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain('parser details');
  });
  it.each(['absent', 'false', 'truthy', 'throws'] as const)('denies writes when authorization is %s', async mode => {
    const { tool, execute } = register('write');
    const authorizeWrite = mode === 'absent' ? undefined : async () => {
      if (mode === 'throws') throw new Error('private authorization configuration');
      return mode === 'truthy' ? 1 as unknown as boolean : false;
    };
    const result = await runToolSession({ model: modelCalling(call('w')), tools: [tool], messages, authorizeWrite });
    expect(outputs(result.transcript)).toEqual([{ ok: false, error: 'write_denied' }]);
    expect(execute).not.toHaveBeenCalled();
  });
  it('only dispatches the validated write explicitly accepted by the host', async () => {
    const { tool, execute } = register('write');
    const authorizeWrite: NonNullable<HarnessSessionOptions['authorizeWrite']> = ({ callId, args }) => {
      expect(args).toEqual({ node: 'x' });
      return callId === 'allowed';
    };
    const result = await runToolSession({ messages, model: modelCalling(call('allowed'), call('denied')), tools: [tool], authorizeWrite });
    expect(outputs(result.transcript)).toEqual([{ ok: true, value: 'ready' }, { ok: false, error: 'write_denied' }]);
    expect(execute).toHaveBeenCalledExactlyOnceWith({ node: 'x' }, expect.objectContaining({ callId: 'allowed' }));
  });
  it('checks cancellation again immediately after asynchronous write approval', async () => {
    const { tool, execute } = register('write');
    const controller = new AbortController();
    const result = runToolSession({ messages, tools: [tool], model: modelCalling(call('w')), signal: controller.signal,
      authorizeWrite: async () => { await Promise.resolve(); controller.abort(new Error('user cancelled')); return true; } });
    await expect(result).rejects.toThrow('user cancelled');
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(['projection', 'model', 'approval', 'tool'] as const)(
    'settles cancellation while an uncooperative %s is still pending', async boundary => {
      const controller = new AbortController();
      const reason = new Error('stop this run');
      let enter!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const pause = async (stage: typeof boundary) => {
        if (stage === boundary) { enter(); await gate; }
      };
      const execute = vi.fn(async () => { await pause('tool'); return 'late result'; });
      const tool = defineHarnessTool({ ...register('write').tool, parseArgs, execute });
      const authorizeWrite = vi.fn(async () => { await pause('approval'); return true; });
      const model: HarnessModel = vi.fn(async input => {
        await pause('model');
        return modelCalling(call('first'), call('must-not-run'))(input);
      });
      const events: string[] = [];
      const projectContext: NonNullable<HarnessSessionOptions['projectContext']> = async history => {
        await pause('projection');
        return history;
      };
      const result = runToolSession({ messages, signal: controller.signal, tools: [tool], model, authorizeWrite, projectContext,
        onEvent(event) { if (event.type === 'run_finished') events.push(event.reason); } })
        .then(() => 'unexpected-success', err => err);
      await entered;
      controller.abort(reason);
      try {
        const outcome = await Promise.race([result, new Promise(resolve => setImmediate(() => resolve('pending')))]);
        expect(outcome).toBe(reason);
        expect(events).toEqual(['aborted']);
      } finally {
        release();
        await result;
      }
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(model).toHaveBeenCalledTimes(boundary === 'projection' ? 0 : 1);
      expect(authorizeWrite).toHaveBeenCalledTimes(boundary === 'tool' || boundary === 'approval' ? 1 : 0);
      expect(execute).toHaveBeenCalledTimes(boundary === 'tool' ? 1 : 0);
      expect(events).toEqual(['aborted']);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    });
  it('passes the active cancellation signal to async context projection', async () => {
    const controller = new AbortController();
    const projectContext = vi.fn((history: readonly HarnessMessage[]) => history);
    await runToolSession({ messages, model: () => ({ text: 'OK' }), signal: controller.signal, projectContext });
    expect(projectContext).toHaveBeenCalledWith(messages, 0, controller.signal);
  });
  it('releases host wait listeners on success and on synchronous or asynchronous failure', async () => {
    const controller = new AbortController();
    const existingListener = vi.fn();
    controller.signal.addEventListener('abort', existingListener);
    const failure = new Error('model failed');
    const models: HarnessModel[] = [() => ({ text: 'ok' }), () => { throw failure; }, () => Promise.reject(failure)];
    for (const [i, model] of models.entries()) {
      const outcome = runToolSession({ messages, model, signal: controller.signal });
      if (i === 0) await expect(outcome).resolves.toMatchObject({ kind: 'finished' });
      else await expect(outcome).rejects.toBe(failure);
      expect(getEventListeners(controller.signal, 'abort')).toEqual([existingListener]);
    }
  });
  it.each(['same_batch', 'prior_step', 'supplied_history'] as const)('preflights the complete batch against %s before dispatch', async mode => {
    const { tool, execute } = register();
    const initial: HarnessMessage[] = mode !== 'supplied_history' ? messages : [...messages,
      { role: 'assistant', content: '', toolCalls: [call('seen')] }, { role: 'tool', toolCallId: 'seen', content: 'ok' }];
    const model: HarnessModel = ({ step }) => {
      if (mode === 'prior_step' && step === 0) return { text: '', toolCalls: [call('seen')] };
      return { text: '', toolCalls: [call(mode === 'same_batch' ? 'seen' : 'fresh'), call('seen')] };
    };
    await expect(runToolSession({ model, tools: [tool], messages: initial })).rejects.toThrow(/batch|Repeated/);
    expect(execute).toHaveBeenCalledTimes(mode === 'prior_step' ? 1 : 0);
  });
  it('returns stable termination reasons and consumes a shared budget exactly once per model decision', async () => {
    const budget = new HarnessBudget({ modelCalls: 1, delegations: 0 });
    const { tool } = register();
    const model = vi.fn(modelCalling(call('first')));
    const events: HarnessEvent[] = [];
    const first = await runToolSession({ model, tools: [tool], messages, budget, onEvent: event => { events.push(event); } });
    expect(first).toMatchObject({ kind: 'budget_exhausted', text: '' });
    expect(events.at(-1)).toEqual({ type: 'run_finished', reason: 'budget_exhausted', steps: 1 });
    expect(outputs(first.transcript)).toHaveLength(1);
    const second = await runToolSession({ model, messages, budget });
    expect(second.kind).toBe('budget_exhausted');
    expect(model).toHaveBeenCalledTimes(1);
    expect((await runToolSession({ model, tools: [tool], messages, maxSteps: 1 })).kind).toBe('max_steps');
  });
  it('reports zero model decisions and skips external context projection when the shared budget is empty', async () => {
    const budget = new HarnessBudget({ modelCalls: 0, delegations: 0 });
    const events: HarnessEvent[] = [];
    const projectContext = vi.fn(() => { throw new Error('projection should have been skipped'); });
    const model = vi.fn(modelCalling());
    const result = await runToolSession({ messages, model, projectContext, budget, onEvent: e => { events.push(e); } });
    expect(result.kind).toBe('budget_exhausted');
    expect(projectContext).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: 'run_started', maxSteps: 8 }, { type: 'run_finished', reason: 'budget_exhausted', steps: 0 }]);
  });
  it('emits a single terminal event for a pre-cancelled session without inspecting history', async () => {
    const controller = new AbortController();
    const reason = new Error('queued session cancelled');
    controller.abort(reason);
    const events: HarnessEvent[] = [];
    const model = vi.fn(modelCalling());
    // An invalid initial exchange distinguishes input validation from admission.
    await expect(runToolSession({ messages: [{ role: 'tool', toolCallId: 'orphan', content: '' }],
      signal: controller.signal, model, onEvent: e => { events.push(e); } })).rejects.toBe(reason);
    expect(events).toEqual([{ type: 'run_started', maxSteps: 8 }, { type: 'run_finished', reason: 'aborted', steps: 0 }]);
    expect(model).not.toHaveBeenCalled();
  });
  it('records only the model decision that actually won a shared budget race during projection', async () => {
    const budget = new HarnessBudget({ modelCalls: 1, delegations: 0 });
    const events: HarnessEvent[] = [];
    const model = vi.fn(() => ({ text: 'ready' }));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const delayed = runToolSession({ messages, model, budget, onEvent: e => { events.push(e); },
      projectContext: async history => { await gate; return history; } });
    try {
      expect((await runToolSession({ messages, model, budget })).kind).toBe('finished');
    } finally { release(); }
    expect((await delayed).kind).toBe('budget_exhausted');
    expect(model).toHaveBeenCalledOnce();
    expect(events).toEqual([{ type: 'run_started', maxSteps: 8 }, { type: 'run_finished', reason: 'budget_exhausted', steps: 0 }]);
  });
  it('a failed projection spends no model calls and reports the error before the first decision', async () => {
    const budget = new HarnessBudget({ modelCalls: 1, delegations: 0 });
    const events: HarnessEvent[] = [];
    const model = vi.fn(modelCalling());
    const failure = new Error('context unavailable');
    await expect(runToolSession({ messages, budget, model, projectContext: () => { throw failure; },
      onEvent: e => { events.push(e); } })).rejects.toBe(failure);
    expect(budget.remaining().modelCalls).toBe(1);
    expect(model).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: 'run_started', maxSteps: 8 }, { type: 'run_finished', reason: 'error', steps: 0 }]);
  });
  it.each([false, true])('recognizes tool IDs imported by projection even after compaction=%s', async compacted => {
    const { tool, execute } = register('write');
    const authorizeWrite = vi.fn(() => true);
    const projectContext: NonNullable<HarnessSessionOptions['projectContext']> = (history, step) =>
      step === 0 ? [...history, { role: 'assistant', content: '', toolCalls: [call('previous-write')] },
        { role: 'tool', content: 'already executed', toolCallId: 'previous-write' }] : history;
    const model: HarnessModel = ({ step }) => compacted && step === 0
      ? { text: '', toolCalls: [call('advance', 'missing')] }
      : { text: '', toolCalls: [call('fresh'), call('previous-write')] };
    await expect(runToolSession({ messages, model, tools: [tool], authorizeWrite, projectContext }))
      .rejects.toThrow('Repeated tool call ID');
    expect(authorizeWrite).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it('enforces UTF-8 result limits, accepts an exact fit, and redacts unserializable values and failures', async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const exact = 'x'.repeat(64 - JSON.stringify({ ok: true, value: '' }).length);
    for (const [value, observation] of [
      [exact, { ok: true, value: exact }], ['画'.repeat(22), { ok: false, error: 'result_too_large' }],
      [cycle, { ok: false, error: 'result_not_serializable' }], [undefined, { ok: false, error: 'result_not_serializable' }],
      [new Map([['node', 1]]), { ok: false, error: 'result_not_serializable' }],
    ] as const) {
      const { tool } = register('read', value);
      // Use the explicit value below, including undefined which otherwise defaults in register().
      const returning = defineHarnessTool({ ...tool, parseArgs, execute: () => value });
      const result = await runToolSession({ model: modelCalling(call('r')), messages, tools: [returning], maxToolResultBytes: 64 });
      expect(outputs(result.transcript)).toEqual([observation]);
    }
    const throwing = defineHarnessTool({ ...register().tool, parseArgs, execute: () => { throw new Error('sensitive details'); } });
    const failed = await runToolSession({ model: modelCalling(call('f')), tools: [throwing], messages });
    expect(outputs(failed.transcript)).toEqual([{ ok: false, error: 'tool_failed' }]);
  });
  it('retains original history across projection, matches unchanged tool turn copies and isolates reused model callbacks by run', async () => {
    const { tool } = register();
    const events: unknown[] = [];
    const secret = { thinkingSignature: 'private-marker' };
    const model: HarnessModel = ({ step, messages: projected, privateStateFor }) => {
      expect(projected[0].content).toBe('summary');
      if (step === 0) return { text: '', toolCalls: [call('r')], privateState: secret };
      const prior = projected.find(m => m.role === 'assistant')!;
      expect(privateStateFor(prior)).toBe(secret);
      expect(privateStateFor({ ...prior, content: 'altered' })).toBeUndefined();
      return { text: 'projected OK' };
    };
    const first = await runToolSession({ messages, tools: [tool], model, onEvent: event => { events.push(event); },
      projectContext: history => [{ role: 'user', content: 'summary' }, ...structuredClone(history.slice(1))] });
    expect(first.transcript[0]).toEqual(messages[0]);
    expect(Object.isFrozen(first.transcript)).toBe(true);
    expect(JSON.stringify({ first, events })).not.toContain('private-marker');
    await runToolSession({ messages: first.transcript, model: ({ messages, privateStateFor }) => {
      expect(messages.every(message => privateStateFor(message) === undefined)).toBe(true);
      return { text: 'new run' };
    } });
  });
  it('fails before model dispatch on orphan observations and incomplete projected exchanges', async () => {
    const model = vi.fn(modelCalling(call('r')));
    const { tool } = register();
    await expect(runToolSession({ messages: [{ role: 'tool', toolCallId: 'orphan', content: '' }], model })).rejects.toThrow('Unmatched');
    await expect(runToolSession({ messages, tools: [tool], model, projectContext: history => history.filter(m => m.role !== 'tool') })).rejects.toThrow('Incomplete');
    expect(model).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid effect classifications, repeated registrations, and invalid byte limits', async () => {
    const { tool } = register();
    const model = vi.fn(modelCalling());
    for (const tools of [[tool, tool], [{ ...tool, effect: undefined as any }]]) {
      await expect(runToolSession({ messages, model, tools })).rejects.toThrow('registration');
    }
    await expect(runToolSession({ messages, model, maxToolResultBytes: 1 })).rejects.toThrow('byte limit');
    expect(model).not.toHaveBeenCalled();
  });
});

describe('production gateway facade over HTTP', () => {
  it('discards a truncated generation before any proposed write can be authorized', async () => {
    const { tool, execute } = register('write');
    const authorizeWrite = vi.fn(() => true);
    const transport = { complete: vi.fn(async () => ({ text: 'partial', toolCalls: [call('w')], truncated: true, tokensIn: 8, tokensOut: 16 })) };
    const model = createGatewayHarnessModel(transport, {
      id: 'limit', name: 'limit', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1', modelId: 'test',
    }, { system: 'Edit canvas' });
    await expect(runToolSession({ messages, tools: [tool], model, authorizeWrite })).rejects.toThrow('Incomplete');
    expect(authorizeWrite).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(['openai_chat_completions', 'anthropic_messages', 'openai_responses'] as const)(
    'completes two %s requests, forwards the observation and keeps private replay out of the transcript', async protocol => {
      const requests: any[] = [];
      const requestPaths: string[] = [];
      const { tool, execute } = register('read', 'canvas-ready');
      const signature = 'provider-private-signature';
      const callId = 'tool-1';
      const events: unknown[] = [];
      const server = createServer(async (req, res) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const body = JSON.parse(Buffer.concat(chunks).toString());
          requests.push(body);
          requestPaths.push(req.url!);
          const responses = protocol === 'openai_responses';
          const anthropic = protocol === 'anthropic_messages';
          const callName = 'inspect';
          const input = { node: 'x' };
          const args = JSON.stringify(input);
          let payload;
          if (requests.length === 1) {
            if (responses) payload = { status: 'completed', output: [
              { type: 'reasoning', id: 'private-id', encrypted_content: signature },
              { type: 'function_call', id: 'provider-item-id', call_id: callId, name: callName, arguments: args },
            ] };
            else if (anthropic) payload = { content: [
              { type: 'thinking', thinking: 'hidden thoughts', signature },
              { type: 'tool_use', id: callId, name: callName, input },
            ], stop_reason: 'tool_use' };
            else payload = { choices: [{ message: {
              reasoning_content: 'hidden thoughts', reasoning_details: [{ type: 'reasoning.encrypted', data: signature }],
              tool_calls: [{ id: callId, type: 'function', function: { name: callName, arguments: args } }],
            }, finish_reason: 'tool_calls' }] };
          } else {
            const raw = responses ? body.input.at(-1).output : anthropic ? body.messages.at(-1).content[0].content : body.messages.at(-1).content;
            const text = 'result=' + JSON.parse(raw).value;
            if (responses) payload = { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] };
            else if (anthropic) payload = { content: [{ type: 'text', text }] };
            else payload = { choices: [{ message: { content: text } }] };
          }
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end(gatewayFixtureFrames(payload));
        } catch {
          res.writeHead(400); res.end();
        }
      });
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      try {
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
        const streamed: string[] = [];
        const model = createGatewayHarnessModel(new GatewayLlmTransport(new GatewayHttpService()),
          { id: 'local', name: 'session test', baseUrl: origin + '/v1', protocol, modelId: 'test-model' },
          { system: 'Inspect a canvas', onText: chunk => streamed.push(chunk), outputTokens: 256 });
        const result = await runToolSession({ model, messages, tools: [tool], onEvent: event => { events.push(event); },
          projectContext: history => structuredClone(history) });
        const path = protocol === 'openai_chat_completions' ? '/v1/chat/completions' : protocol === 'anthropic_messages' ? '/v1/messages' : '/v1/responses';
        expect(requestPaths).toEqual([path, path]);
        expect(result).toMatchObject({ kind: 'finished', text: 'result=canvas-ready' });
        expect(streamed.join('')).toBe('result=canvas-ready');
        expect(execute).toHaveBeenCalledOnce();
        expect(JSON.stringify(requests[1])).toContain(signature);
        const second = requests[1];
        if (protocol === 'openai_responses') {
          expect(second.input).toContainEqual(expect.objectContaining({ type: 'function_call', id: 'provider-item-id', call_id: callId }));
          expect(second.input.at(-1)).toMatchObject({ type: 'function_call_output', call_id: callId });
        } else if (protocol === 'anthropic_messages') {
          expect(second.messages.at(-2).content[0]).toMatchObject({ type: 'thinking', signature });
          expect(second.messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: callId });
        } else {
          expect(second.messages.at(-2)).toMatchObject({ reasoning_content: 'hidden thoughts' });
          expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: callId });
        }
        expect(JSON.stringify({ result, events })).not.toMatch(/provider-private-signature|hidden thoughts|provider-item-id/);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
});
