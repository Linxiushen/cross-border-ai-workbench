import { describe, expect, it } from 'vitest';
import { AnthropicContentAccumulator, boundedAnthropicOutput } from './gateway-anthropic.adapter';
import { GatewayToolCall, gatewayMessages } from './gateway-llm.transport';

const start = (index: unknown, content_block: unknown) => ({ type: 'content_block_start', index, content_block });
const delta = (index: number, delta: unknown) => ({ type: 'content_block_delta', index, delta });

describe('Anthropic private content lifecycle', () => {
  it('refuses a tool continuation whose thinking signature was lost', () => {
    const calls = new Map<number, GatewayToolCall>();
    const adapter = new AnthropicContentAccumulator(calls, () => {});
    adapter.accept(start(0, { type: 'thinking', thinking: 'private reasoning' }));
    adapter.accept(start(1, { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} }));
    expect(() => adapter.finish()).toThrow(/完整推理签名/);
  });

  it.each([-1, 256, null, '0', NaN])('rejects malformed block indexes without overwriting any tool state: %s', (index) => {
    const calls = new Map<number, GatewayToolCall>();
    const adapter = new AnthropicContentAccumulator(calls, () => {});
    expect(() => adapter.accept(start(index, { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} }))).toThrow(/索引/);
    expect(calls.size).toBe(0);
  });

  it('rejects duplicate starts instead of replacing a previously assembled invocation', () => {
    const calls = new Map<number, GatewayToolCall>();
    const adapter = new AnthropicContentAccumulator(calls, () => {});
    adapter.accept(start(0, { type: 'tool_use', id: 'call-1', name: 'lookup', input: {} }));
    expect(() => adapter.accept(start(0, { type: 'tool_use', id: 'call-2', name: 'lookup', input: {} }))).toThrow(/重复/);
    expect(calls.get(0)?.id).toBe('call-1');
  });

  it('rejects signature fragments attached to text blocks', () => {
    const adapter = new AnthropicContentAccumulator(new Map(), () => {});
    adapter.accept(start(0, { type: 'text', text: 'visible' }));
    expect(() => adapter.accept(delta(0, { type: 'signature_delta', signature: 'invalid' }))).toThrow(/有效推理块/);
  });

  it('enforces the UTF-8 byte limit on opaque redacted blocks, rather than counting characters only', () => {
    const adapter = new AnthropicContentAccumulator(new Map(), () => {});
    const block = { type: 'redacted_thinking', data: '汉'.repeat(400_000) };
    expect(block.data.length).toBeLessThan(1_048_576);
    expect(() => adapter.accept(start(0, block))).toThrow(/私有上下文超过/);
    expect(() => boundedAnthropicOutput([block])).toThrow(/私有上下文超过/);
  });

  it('bounds private content across multiple individually small signature fragments', () => {
    const adapter = new AnthropicContentAccumulator(new Map(), () => {});
    adapter.accept(start(0, { type: 'thinking', thinking: '' }));
    adapter.accept(delta(0, { type: 'signature_delta', signature: 'a'.repeat(600_000) }));
    expect(() => adapter.accept(delta(0, { type: 'signature_delta', signature: 'b'.repeat(600_000) }))).toThrow(/私有上下文超过/);
  });

  it('retains streamed citations without rendering them as text or changing block order', () => {
    const text: unknown[] = [];
    const adapter = new AnthropicContentAccumulator(new Map(), (value) => text.push(value));
    const citation = { type: 'char_location', cited_text: 'source text', document_index: 0, start_char_index: 0, end_char_index: 11 };
    adapter.accept(start(0, { type: 'text', text: 'Quoted ' }));
    adapter.accept(delta(0, { type: 'text_delta', text: 'result' }));
    adapter.accept(delta(0, { type: 'citations_delta', citation }));
    expect(text).toEqual(['Quoted ', 'result']);
    expect(adapter.finish()).toEqual([{ type: 'text', text: 'Quoted result', citations: [citation] }]);
  });

  it('does not modify saved private blocks when adjacent assistant messages are merged for the provider', () => {
    const original = [{ type: 'thinking', thinking: 'private', signature: 'opaque' }, { type: 'text', text: 'answer' }];
    const messages = [{ role: 'assistant' as const, content: 'answer', anthropicOutput: original }, { role: 'assistant' as const, content: 'more text' }];
    expect(gatewayMessages('anthropic_messages', messages)[0].content).toHaveLength(3);
    expect(original).toHaveLength(2);
    expect(gatewayMessages('anthropic_messages', messages)[0].content).toHaveLength(3);
  });
});
