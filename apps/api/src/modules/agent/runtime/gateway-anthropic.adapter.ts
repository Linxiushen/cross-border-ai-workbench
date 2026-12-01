import type { GatewayAnthropicOutputBlock, GatewayToolCall } from './gateway-llm.transport';

const MAX_BLOCKS = 256;
const MAX_REPLAY_BYTES = 1_048_576;

/** Only the current run retains these provider blocks. Thinking/signatures are
 * protocol state, not user-visible text or persisted conversation history. */
export function boundedAnthropicOutput(blocks: GatewayAnthropicOutputBlock[]): GatewayAnthropicOutputBlock[] {
  if (blocks.length > MAX_BLOCKS || blocks.some((block) => !block || typeof block !== 'object' || Array.isArray(block) || typeof block.type !== 'string')) {
    throw new Error('Anthropic 返回了无效的内容块');
  }
  if (Buffer.byteLength(JSON.stringify(blocks), 'utf8') > MAX_REPLAY_BYTES) throw new Error('Anthropic 私有上下文超过本轮上限');
  const hasTools = blocks.some((block) => block.type === 'tool_use');
  for (const block of blocks) {
    if (block.type === 'thinking' && (typeof block.thinking !== 'string' ||
      (hasTools && (typeof block.signature !== 'string' || !block.signature)))) throw new Error('Anthropic 未返回完整推理签名');
    if (block.type === 'redacted_thinking' && typeof block.data !== 'string') throw new Error('Anthropic 未返回完整推理上下文');
  }
  return blocks;
}

export class AnthropicContentAccumulator {
  private readonly blocks = new Map<number, GatewayAnthropicOutputBlock>();
  private bytes = 0;

  constructor(private readonly calls: Map<number, GatewayToolCall>, private readonly emitText: (delta: unknown) => void) {}

  private index(value: unknown): number {
    if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= MAX_BLOCKS) throw new Error('Anthropic 内容块索引无效');
    return value as number;
  }

  private account(value: string) {
    this.bytes += Buffer.byteLength(value, 'utf8');
    if (this.bytes > MAX_REPLAY_BYTES) throw new Error('Anthropic 私有上下文超过本轮上限');
  }

  private append(block: GatewayAnthropicOutputBlock, key: string, value: unknown) {
    if (typeof value !== 'string' || (block[key] !== undefined && typeof block[key] !== 'string')) throw new Error('Anthropic 内容块片段无效');
    this.account(value);
    block[key] = (block[key] ?? '') + value;
  }

  accept(event: any) {
    if (event.type === 'content_block_start') {
      const index = this.index(event.index);
      const block = event.content_block;
      if (!block || typeof block !== 'object' || Array.isArray(block) || typeof block.type !== 'string' || this.blocks.has(index)) throw new Error('Anthropic 返回了无效或重复的内容块');
      if (block.type === 'tool_use' && (typeof block.id !== 'string' || !block.id || block.id.length > 256 ||
        typeof block.name !== 'string' || !block.name || block.name.length > 64)) throw new Error('Anthropic 工具调用标识无效');
      this.account(JSON.stringify(block));
      this.blocks.set(index, { ...block });
      if (block.type === 'tool_use') this.calls.set(index, { id: block.id, name: block.name, arguments: Object.keys(block.input ?? {}).length ? JSON.stringify(block.input) : '' });
      if (block.type === 'text') this.emitText(block.text);
      return;
    }
    if (event.type !== 'content_block_delta') return;
    const delta = event.delta;
    const index = this.index(event.index ?? (delta?.type === 'text_delta' ? 0 : undefined));
    // Some compatible gateways send text deltas without a start event.
    if (!this.blocks.has(index) && delta?.type === 'text_delta') this.blocks.set(index, { type: 'text', text: '' });
    const block = this.blocks.get(index);
    if (!block) throw new Error('Anthropic 内容块片段未关联到有效内容块');
    if (delta?.type === 'text_delta') {
      if (block.type !== 'text') throw new Error('Anthropic 内容块片段类型不匹配');
      this.append(block, 'text', delta.text);
      this.emitText(delta.text);
    } else if (delta?.type === 'thinking_delta' || delta?.type === 'signature_delta') {
      if (block.type !== 'thinking') throw new Error('Anthropic 推理片段未关联到有效推理块');
      const key = delta.type === 'thinking_delta' ? 'thinking' : 'signature';
      this.append(block, key, delta[key]);
    } else if (delta?.type === 'input_json_delta') {
      const call = this.calls.get(index);
      if (!call || block.type !== 'tool_use' || typeof delta.partial_json !== 'string') throw new Error('Anthropic 工具参数片段无效');
      this.account(delta.partial_json);
      call.arguments += delta.partial_json;
    } else if (delta?.type === 'citations_delta') {
      if (block.type !== 'text' || !delta.citation || typeof delta.citation !== 'object') throw new Error('Anthropic 引用片段无效');
      this.account(JSON.stringify(delta.citation));
      const citations = Array.isArray(block.citations) ? block.citations : [];
      block.citations = [...citations, delta.citation];
    }
  }

  finish(): GatewayAnthropicOutputBlock[] {
    const blocks = [...this.blocks.entries()].sort(([a], [b]) => a - b).map(([index, block]) => {
      const call = this.calls.get(index);
      return block.type === 'tool_use' && call ? { ...block, input: JSON.parse(call.arguments || '{}') } : block;
    });
    return boundedAnthropicOutput(blocks);
  }
}
