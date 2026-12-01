import type { GatewayCompletion, GatewayMessage, GatewayResponsesOutputItem, GatewayToolCall } from './gateway-llm.transport';
import { isDeepStrictEqual } from 'node:util';

function boundedOutput(items: unknown[]): GatewayResponsesOutputItem[] {
  if (items.length > 256) throw new Error('Responses 输出项过多');
  let size = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Responses 输出项格式无效');
    const record = item as Record<string, unknown>;
    if (typeof record.type !== 'string' || !record.type || record.type.length > 64 || (record.id !== undefined && (typeof record.id !== 'string' || record.id.length > 256))) throw new Error('Responses 输出项格式无效');
    size += JSON.stringify(item).length;
    if (size > 1_048_576) throw new Error('Responses 私有上下文超过本轮上限');
  }
  return items as GatewayResponsesOutputItem[];
}

/** Responses function_call.id identifies an output item; call_id identifies the
 * invocation whose result must be returned. Never substitute one for the other. */
export function gatewayResponsesInput(messages: GatewayMessage[]): any[] {
  return messages.flatMap<any>((m) => {
    if (m.role === 'tool') return [{ type: 'function_call_output', call_id: m.toolCallId, output: m.content }];
    // Stateless reasoning models require every output item since the last user
    // message to be replayed untouched, including phase and opaque encrypted
    // reasoning. These fields never enter the public event or persisted history.
    if (m.role === 'assistant' && m.responsesOutput?.length) return boundedOutput(m.responsesOutput);
    const content = [
      ...(m.content ? [{ type: m.role === 'assistant' ? 'output_text' : 'input_text', text: m.content }] : []),
      ...(m.images ?? []).map((url) => ({ type: 'input_image', image_url: url, detail: 'auto' })),
    ];
    return [
      ...(content.length ? [{ role: m.role, content }] : []),
      ...(m.toolCalls ?? []).map((c) => ({ type: 'function_call', ...(c.itemId ? { id: c.itemId } : {}), call_id: c.id, name: c.name, arguments: c.arguments })),
    ];
  });
}

export class ResponsesAccumulator {
  private readonly itemIndexes = new Map<string, number>();
  private readonly completedItems = new Map<number, GatewayResponsesOutputItem>();
  private readonly pendingReasoning = new Map<number, string | undefined>();
  private readonly reasoningIndexes = new Map<number, string | undefined>();
  private sawReasoningEvent = false;
  constructor(private readonly calls: Map<number, GatewayToolCall>, private readonly result: GatewayCompletion, private readonly emitText: (delta: unknown) => void) {}

  private index(e: any): number {
    const index = e.output_index ?? this.itemIndexes.get(e.item_id);
    if (!Number.isInteger(index) || index < 0 || index > 255) throw new Error('Responses 工具事件缺少有效输出索引');
    return index;
  }

  private item(item: any, index: number) {
    if (item?.type !== 'function_call') return;
    if (!Number.isInteger(index) || index < 0 || index > 255 || typeof item.id !== 'string' || typeof item.call_id !== 'string' || typeof item.name !== 'string') throw new Error('Responses 返回的工具调用不完整');
    if (item.id.length > 256 || item.call_id.length > 256 || item.name.length > 64) throw new Error('Responses 工具标识过长');
    const previous = this.calls.get(index);
    if (previous && (previous.id !== item.call_id || previous.itemId !== item.id || previous.name !== item.name)) throw new Error('Responses 工具调用标识发生变化');
    const knownIndex = this.itemIndexes.get(item.id);
    if (knownIndex !== undefined && knownIndex !== index) throw new Error('Responses 返回了重复的输出项标识');
    const argumentsText = typeof item.arguments === 'string' ? item.arguments : previous?.arguments ?? '';
    if (argumentsText.length > 1_048_576) throw new Error('模型工具参数过大');
    this.calls.set(index, { id: item.call_id, itemId: item.id, name: item.name, arguments: argumentsText });
    this.itemIndexes.set(item.id, index);
    if (this.calls.size > 16) throw new Error('本轮工具调用数量超过上限');
  }

  accept(e: any): boolean {
    if (typeof e.type === 'string' && e.type.startsWith('response.reasoning')) this.sawReasoningEvent = true;
    if (e.type === 'response.failed' || e.type === 'response.error' || e.response?.status === 'failed') throw new Error('模型网关报告生成失败，请在网关后台检查请求记录');
    if (e.type === 'response.output_text.delta' || e.type === 'response.refusal.delta') this.emitText(e.delta);
    if (e.type === 'response.output_item.added' || e.type === 'response.output_item.done') {
      const index = this.index(e);
      this.item(e.item, index);
      if (e.item?.type === 'reasoning') {
        this.reasoningIndexes.set(index, e.item.id);
        if (e.type.endsWith('.added')) this.pendingReasoning.set(index, e.item.id);
        else this.pendingReasoning.delete(index);
      }
      if (e.type.endsWith('.done')) {
        const output = boundedOutput([e.item])[0];
        this.completedItems.set(index, output);
        boundedOutput([...this.completedItems.values()]);
      }
    }
    if (e.type === 'response.function_call_arguments.delta' || e.type === 'response.function_call_arguments.done') {
      const index = this.index(e);
      const call = this.calls.get(index);
      if (!call || (e.item_id && call.itemId !== e.item_id)) throw new Error('Responses 工具参数未关联到有效调用');
      if (e.type.endsWith('.delta')) {
        if (typeof e.delta !== 'string') throw new Error('Responses 工具参数片段无效');
        call.arguments += e.delta;
      } else if (typeof e.arguments === 'string') call.arguments = e.arguments;
      if (call.arguments.length > 1_048_576) throw new Error('模型工具参数过大');
    }
    if (e.type !== 'response.completed' && e.type !== 'response.incomplete') return false;
    const response = e.response ?? {};
    this.result.truncated = e.type === 'response.incomplete' || response.status === 'incomplete';
    if (response.status != null && response.status !== 'completed' && response.status !== 'incomplete') {
      throw new Error('Responses 未完成本轮回复');
    }
    if (Array.isArray(response.output)) {
      this.result.responsesOutput = boundedOutput(response.output);
      for (const [index, id] of this.reasoningIndexes) {
        if (response.output[index]?.type !== 'reasoning' || (id && response.output[index]?.id !== id)) throw new Error('Responses 未返回完整推理上下文');
        const completed = this.completedItems.get(index);
        // Do not silently erase a signature or other opaque provider field
        // present in item.done when a terminal gateway payload is lossy.
        if (completed && Object.keys(completed).some((key) => !isDeepStrictEqual(response.output[index][key], completed[key]))) throw new Error('Responses 未返回完整推理上下文');
      }
      // A terminal snapshot supersedes provisional item.added events. Every
      // streamed function call must still occupy its original output slot.
      if (!this.result.truncated) {
        for (const index of this.calls.keys()) {
          if (response.output[index]?.type !== 'function_call') throw new Error('Responses 最终工具调用清单不完整');
        }
      }
      response.output.forEach((item: any, index: number) => this.item(item, index));
    } else {
      if (this.pendingReasoning.size) throw new Error('Responses 未返回完整推理上下文');
      if (this.completedItems.size) {
        // Compatible servers may omit final response.output. Completed items
        // retain their original output order; reconstruct only missing function
        // items for older gateways that emit argument deltas without item.done.
        for (const [index, call] of this.calls) {
          if (!this.completedItems.has(index)) this.completedItems.set(index, { type: 'function_call', id: call.itemId, call_id: call.id, name: call.name, arguments: call.arguments });
        }
        const items = [...this.completedItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
        if (this.result.text && !items.some((item) => item.type === 'message')) items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: this.result.text }] });
        this.result.responsesOutput = boundedOutput(items);
      }
    }
    if (this.result.responsesOutput) {
      if (!this.result.truncated && this.result.responsesOutput.some((item) => item.type === 'function_call' &&
        ((item.status !== undefined && item.status !== 'completed') || typeof item.arguments !== 'string' || !item.arguments))) {
        throw new Error('Responses 返回的工具调用不完整');
      }
      const finalText = this.result.responsesOutput.flatMap((item: any) => item.type === 'message' && Array.isArray(item.content) ? item.content : [])
        .map((part: any) => part.type === 'output_text' ? part.text ?? '' : part.type === 'refusal' ? part.refusal ?? '' : '').join('');
      if (!this.result.text) this.emitText(finalText);
      else if (finalText.startsWith(this.result.text)) this.emitText(finalText.slice(this.result.text.length));
    }
    if (this.sawReasoningEvent && this.calls.size && !this.result.responsesOutput?.some((item) => item.type === 'reasoning')) throw new Error('Responses 未返回完整推理上下文');
    const count = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? Math.min(2_147_483_647, Math.max(0, Math.floor(n))) : 0;
    this.result.tokensIn = count(response.usage?.input_tokens);
    this.result.tokensOut = count(response.usage?.output_tokens);
    return true;
  }
}
