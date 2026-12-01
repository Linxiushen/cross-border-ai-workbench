import { expect, it, vi } from 'vitest';
import { createGatewayHarnessModel } from '../runtime/gateway-harness-model';
import type { GatewayMessage } from '../runtime/gateway-llm.transport';
import { createPiModel } from './pi-model';
import { defineHarnessTool, runToolSession, type HarnessModel } from './tool-session';

type Family = 'gateway' | 'pi';
const privateMarker = 'signature-known-only-to-origin';
const args = { sku: 'sku-39' };
const publicCall = { id: 'lookup-1', name: 'stock', arguments: JSON.stringify(args) };
const tool = defineHarnessTool({
  name: 'stock', description: 'Get stock', effect: 'read',
  inputSchema: { type: 'object', properties: { sku: { type: 'string' } } },
  parseArgs: value => value,
  execute: value => { expect(value).toEqual(args); return 'verified-19'; },
});

function adapter(family: Family, capture: (messages: unknown[]) => void, isToolTurn: () => boolean): HarnessModel {
  if (family === 'gateway') {
    return createGatewayHarnessModel({ complete: async (_target, _system, messages: GatewayMessage[]) => {
      capture(messages);
      const first = isToolTurn();
      return { text: first ? 'checking stock' : 'done', toolCalls: first ? [publicCall] : [],
        reasoningContent: first ? privateMarker : undefined, tokensIn: 1, tokensOut: 1, truncated: false };
    } }, { id: 'connection', name: 'fixture', modelId: 'shared-name', protocol: 'openai_chat_completions', baseUrl: 'https://example.invalid' }, { system: 'inventory' });
  }
  return createPiModel({ model: { api: 'fixture', provider: 'fixture', id: 'shared-name' },
    completeSimple: vi.fn().mockImplementation(async (_model, context) => {
      capture(context.messages);
      return isToolTurn()
        ? { role: 'assistant', stopReason: 'toolUse', content: [
          { type: 'thinking', thinkingSignature: privateMarker }, { type: 'text', text: 'checking stock' },
          { type: 'toolCall', id: publicCall.id, name: publicCall.name, arguments: args },
        ] }
        : { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] };
    }),
  });
}

it.each<[Family, Family]>([['gateway', 'pi'], ['pi', 'gateway'], ['gateway', 'gateway'], ['pi', 'pi']])(
  'switching %s → %s preserves the public tool exchange and isolates native protocol state', async (from, to) => {
    const outgoing: unknown[][] = [];
    const origin = adapter(from, () => {}, () => true);
    const next = adapter(to, messages => outgoing.push(messages), () => false);
    const result = await runToolSession({ model: input => (input.step === 0 ? origin : next)(input),
      messages: [{ role: 'user', content: 'check my stock' }], tools: [tool], maxSteps: 2 });
    expect(result).toMatchObject({ kind: 'finished', text: 'done' });
    expect(outgoing).toHaveLength(1);
    const [, turn, observation] = outgoing[0];
    expect(JSON.stringify(outgoing)).not.toContain(privateMarker);
    if (to === 'gateway') {
      expect(turn).toMatchObject({ role: 'assistant', content: 'checking stock', toolCalls: [publicCall] });
      expect(observation).toMatchObject({ role: 'tool', toolCallId: publicCall.id });
    } else {
      expect(turn).toMatchObject({ role: 'assistant', content: [
        { type: 'text', text: 'checking stock' }, { type: 'toolCall', id: publicCall.id, name: 'stock', arguments: args },
      ] });
      expect(observation).toMatchObject({ role: 'toolResult', toolCallId: publicCall.id, toolName: 'stock' });
    }
    expect(JSON.stringify(observation)).toContain('verified-19');
    expect(JSON.stringify(result)).not.toContain(privateMarker);
  },
);

it.each<Family>(['gateway', 'pi'])('the original %s adapter can replay its own native state', async family => {
  const outgoing: unknown[][] = [];
  const model = adapter(family, messages => outgoing.push(messages), () => outgoing.length === 1);
  const result = await runToolSession({ model, messages: [{ role: 'user', content: 'check my stock' }], tools: [tool] });
  expect(JSON.stringify(outgoing[1])).toContain(privateMarker);
  expect(JSON.stringify(result)).not.toContain(privateMarker);
});
