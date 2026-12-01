import { Injectable } from '@nestjs/common';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { gatewayUrl } from '../../model-gateway/gateway-url';
import { MCPToolDefinition } from '../../../mcp/mcp.types';
import { gatewayResponsesInput, ResponsesAccumulator } from './gateway-responses.adapter';
import { agentOutputLimit } from './context-window';
import { gatewayGenerationParameters, ModelCapabilities } from '../../model-gateway/model-capabilities';
import { GatewayUpstreamHttpError } from '../../model-gateway/gateway-upstream.error';
import { AnthropicContentAccumulator, boundedAnthropicOutput } from './gateway-anthropic.adapter';

export interface GatewayTarget {
  id: string;
  name: string;
  protocol: 'openai_chat_completions' | 'anthropic_messages' | 'openai_responses';
  baseUrl: string;
  apiKey?: string;
  modelId: string;
  source?: string;
  capabilities?: Partial<ModelCapabilities>;
}
export interface GatewayToolCall { id: string; name: string; arguments: string; itemId?: string }
export interface GatewayResponsesOutputItem { type: string; [key: string]: unknown }
export interface GatewayAnthropicOutputBlock { type: string; [key: string]: unknown }
export interface GatewayMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  toolCalls?: GatewayToolCall[];
  toolCallId?: string;
  /** Private transient protocol state. Never emitted or persisted. */
  reasoningContent?: string;
  /** Ordered OpenRouter reasoning/signature blocks. Runtime only. */
  reasoningDetails?: Record<string, unknown>[];
  /** Opaque Responses items, including encrypted reasoning. Runtime only. */
  responsesOutput?: GatewayResponsesOutputItem[];
  /** Opaque Anthropic content, including thinking signatures. Runtime only. */
  anthropicOutput?: GatewayAnthropicOutputBlock[];
}
export interface GatewayCompletion {
  text: string;
  toolCalls: GatewayToolCall[];
  tokensIn: number;
  tokensOut: number;
  truncated: boolean;
  reasoningContent?: string;
  reasoningDetails?: Record<string, unknown>[];
  responsesOutput?: GatewayResponsesOutputItem[];
  anthropicOutput?: GatewayAnthropicOutputBlock[];
}

export function gatewayAssistantMessage(answer: GatewayCompletion): GatewayMessage {
  return {
    role: 'assistant', content: answer.text, toolCalls: answer.toolCalls,
    ...(answer.reasoningContent !== undefined ? { reasoningContent: answer.reasoningContent } : {}),
    ...(answer.reasoningDetails !== undefined ? { reasoningDetails: answer.reasoningDetails } : {}),
    ...(answer.responsesOutput !== undefined ? { responsesOutput: answer.responsesOutput } : {}),
    ...(answer.anthropicOutput !== undefined ? { anthropicOutput: answer.anthropicOutput } : {}),
  };
}

export interface GatewayCompletionOptions {
  /** Small no-side-effect probes may use a smaller budget than an Agent turn. */
  outputTokens?: number;
}

export function gatewayTokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(2_147_483_647, Math.max(0, Math.floor(value))) : 0;
}

/** A bounded SSE decoder shared by both gateway protocols. Never logs upstream bodies. */
export async function* readGatewaySse(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const part = await reader.read();
      signal.throwIfAborted();
      buffer += decoder.decode(part.value, { stream: !part.done });
      if (buffer.length > 1_048_576) throw new Error('模型返回的单个事件过大');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        // A consumer may abort while handling the preceding yielded event,
        // even when several frames arrived in the same network read.
        signal.throwIfAborted();
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
        if (data) yield data;
      }
      if (part.done) break;
    }
    // Some compatible servers omit the last blank line.
    signal.throwIfAborted();
    const tail = buffer.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (tail) yield tail;
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function gatewayMessages(protocol: GatewayTarget['protocol'], messages: GatewayMessage[]): any[] {
  if (protocol === 'openai_responses') return gatewayResponsesInput(messages);
  if (protocol === 'openai_chat_completions') return messages.map((m) => ({
    role: m.role,
    content: m.images?.length ? [{ type: 'text', text: m.content }, ...m.images.map((url) => ({ type: 'image_url', image_url: { url } }))] : m.content,
    ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments } })) } : {}),
    ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
    ...(m.reasoningContent !== undefined ? { reasoning_content: m.reasoningContent } : {}),
    ...(m.reasoningDetails?.length ? { reasoning_details: m.reasoningDetails } : {}),
  }));
  const out: any[] = [];
  for (const m of messages) {
    const role = m.role === 'tool' ? 'user' : m.role;
    const content: any[] = m.role === 'assistant' && m.anthropicOutput?.length
      ? [...boundedAnthropicOutput(m.anthropicOutput)]
      : m.role === 'tool'
      ? [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }]
      : [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...(m.images ?? []).map((url) => ({ type: 'image', source: { type: 'url', url } })),
          ...(m.toolCalls ?? []).map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: JSON.parse(t.arguments) })),
        ];
    // Anthropic requires tool results from parallel calls in a single user message.
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content.push(...content);
    else out.push({ role, content: content.length ? content : [{ type: 'text', text: ' ' }] });
  }
  return out;
}

@Injectable()
export class GatewayLlmTransport {
  constructor(private readonly http: GatewayHttpService) {}

  async complete(target: GatewayTarget, system: string, messages: GatewayMessage[], tools: MCPToolDefinition[], signal: AbortSignal, onText: (text: string) => void, options: GatewayCompletionOptions = {}): Promise<GatewayCompletion> {
    signal.throwIfAborted();
    const anthropic = target.protocol === 'anthropic_messages';
    const responses = target.protocol === 'openai_responses';
    if (tools.length && target.capabilities?.toolCalling === false) throw new Error('此模型声明不支持工具调用，请选择支持 Agent 工具的模型或在连接管理中验证能力');
    if (target.capabilities?.vision === false && messages.some((message) => message.images?.length)) throw new Error('此模型声明不支持图片输入，请选择支持视觉的模型');
    const parameters = gatewayGenerationParameters(target.protocol, target.source, target.capabilities,
      Math.min(agentOutputLimit(target.capabilities), options.outputTokens ?? Number.POSITIVE_INFINITY));
    const body = responses ? {
      model: target.modelId, instructions: system, input: gatewayResponsesInput(messages), stream: true, store: false, ...parameters,
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })) } : {}),
    } : anthropic ? {
      model: target.modelId, system, messages: gatewayMessages(target.protocol, messages), ...parameters, stream: true,
      ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })) } : {}),
    } : {
      model: target.modelId, messages: [{ role: 'system', content: system }, ...gatewayMessages(target.protocol, messages)], stream: true,
      ...parameters,
      stream_options: { include_usage: true },
      // DeepSeek thinking requires private reasoning from every historical turn.
      // Chat history intentionally never persists that state, so this preset
      // uses normal mode rather than silently producing broken follow-up calls.
      ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}),
      ...(tools.length && target.source === 'openrouter' ? { provider: { require_parameters: true } } : {}),
    };
    const response = await this.http.request(gatewayUrl(target.baseUrl, responses ? 'responses' : anthropic ? 'messages' : 'chat/completions'), {
      method: 'POST', signal, timeoutMs: 180_000,
      headers: {
        'Content-Type': 'application/json', Accept: 'text/event-stream',
        ...(target.apiKey ? anthropic ? { 'x-api-key': target.apiKey } : { Authorization: `Bearer ${target.apiKey}` } : {}),
        ...(anthropic ? { 'anthropic-version': '2023-06-01' } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new GatewayUpstreamHttpError(response.status);
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel().catch(() => {});
      throw new Error('模型网关未返回 SSE 流，请选择支持流式生成的协议与模型');
    }
    const result: GatewayCompletion = { text: '', toolCalls: [], tokensIn: 0, tokensOut: 0, truncated: false };
    const calls = new Map<number, GatewayToolCall>();
    let reasoningDetailsSize = 0;
    let ended = false;
    let chatFinishReason: string | undefined;
    const text = (delta: unknown) => {
      signal.throwIfAborted();
      if (typeof delta !== 'string') return;
      result.text += delta;
      if (result.text.length > 500_000) throw new Error('模型生成超过本轮输出上限');
      onText(delta);
    };
    const responseEvents = responses ? new ResponsesAccumulator(calls, result, text) : undefined;
    const anthropicContent = anthropic ? new AnthropicContentAccumulator(calls, text) : undefined;
    for await (const data of readGatewaySse(response.body, signal)) {
      if (data === '[DONE]') { if (!responses && !anthropic) ended = true; break; }
      let e: any;
      try { e = JSON.parse(data); } catch { throw new Error('模型网关返回了无效的流式数据'); }
      if (e.error || e.type === 'error') throw new Error('模型网关报告生成失败，请在网关后台检查请求记录');
      if (responseEvents) {
        if (responseEvents.accept(e)) { ended = true; break; }
      } else if (anthropic) {
        if (e.type === 'message_start') {
          const usage = e.message?.usage;
          // Anthropic reports uncached, cache-creation and cache-read inputs separately.
          result.tokensIn = gatewayTokenCount(gatewayTokenCount(usage?.input_tokens)
            + gatewayTokenCount(usage?.cache_creation_input_tokens) + gatewayTokenCount(usage?.cache_read_input_tokens));
          result.tokensOut = gatewayTokenCount(usage?.output_tokens);
        }
        anthropicContent!.accept(e);
        if (e.type === 'message_delta') {
          if (e.usage?.output_tokens !== undefined) result.tokensOut = gatewayTokenCount(e.usage.output_tokens);
          result.truncated = e.delta?.stop_reason === 'max_tokens';
        }
        if (e.type === 'message_stop') { ended = true; break; }
      } else {
        if (e.usage) {
          if (e.usage.prompt_tokens !== undefined) result.tokensIn = gatewayTokenCount(e.usage.prompt_tokens);
          if (e.usage.completion_tokens !== undefined) result.tokensOut = gatewayTokenCount(e.usage.completion_tokens);
        }
        const choice = e.choices?.[0];
        // Providers can send a usage-only chunk after the choice is final.
        // A subsequent choice must never introduce actions or change that final state.
        if (chatFinishReason && choice && (Object.keys(choice.delta ?? {}).length ||
          (choice.finish_reason != null && choice.finish_reason !== chatFinishReason))) {
          throw new Error('模型在回复结束后又返回了新的生成内容');
        }
        const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
        if (typeof reasoning === 'string') {
          result.reasoningContent = (result.reasoningContent ?? '') + reasoning;
          if (result.reasoningContent.length > 500_000) throw new Error('模型推理上下文超过本轮上限');
        }
        if (Array.isArray(choice?.delta?.reasoning_details)) {
          const details = choice.delta.reasoning_details;
          if (details.some((detail: unknown) => !detail || typeof detail !== 'object' || Array.isArray(detail))) throw new Error('模型返回了无效的推理签名数据');
          reasoningDetailsSize += JSON.stringify(details).length;
          result.reasoningDetails ??= [];
          if (result.reasoningDetails.length + details.length > 8192 || reasoningDetailsSize > 500_000) throw new Error('模型推理签名上下文超过本轮上限');
          result.reasoningDetails.push(...details);
        }
        text(choice?.delta?.content);
        text(choice?.delta?.refusal);
        for (const t of choice?.delta?.tool_calls ?? []) {
          const idx = t.index ?? 0;
          if (!Number.isInteger(idx) || idx < 0 || idx >= 16) throw new Error('模型工具调用索引无效');
          const call = calls.get(idx) ?? { id: '', name: '', arguments: '' };
          call.id += t.id ?? '';
          call.name += t.function?.name ?? '';
          call.arguments += t.function?.arguments ?? '';
          if (call.arguments.length > 1_048_576) throw new Error('模型工具参数过大');
          calls.set(idx, call);
        }
        if (choice?.finish_reason) {
          if (choice.finish_reason === 'content_filter') throw new Error('模型因内容限制未完成本轮回复，请调整输入或选择其他模型');
          if (!['stop', 'tool_calls', 'length'].includes(choice.finish_reason)) throw new Error('模型异常结束，未完成本轮回复');
          chatFinishReason = choice.finish_reason;
          ended = true;
          result.truncated = choice.finish_reason === 'length';
        }
      }
      if (calls.size > 16 || [...calls.values()].some((c) => c.arguments.length > 1_048_576 || c.name.length > 64 || c.id.length > 256)) throw new Error('模型工具调用数量或参数超过上限');
    }
    // Terminal events can themselves deliver the final text. Cancellation from
    // that callback must not turn an interrupted turn into a successful result.
    signal.throwIfAborted();
    if (!ended) throw new Error('模型流意外结束，本轮回复可能不完整');
    if (!anthropic && !responses && calls.size && !chatFinishReason) throw new Error('模型工具调用缺少结束标记');
    // A length-limited response may end mid-JSON. Return usage and the visible
    // text without exposing a partially executable call or private replay data.
    if (result.truncated) return { text: result.text, tokensIn: result.tokensIn, tokensOut: result.tokensOut, toolCalls: [], truncated: true };
    result.toolCalls = [...calls.entries()].sort(([a], [b]) => a - b)
      .map(([, call]) => ({ ...call, arguments: anthropic && !call.arguments ? '{}' : call.arguments }));
    if (result.toolCalls.length > 16) throw new Error('本轮工具调用数量超过上限');
    const callIds = new Set<string>();
    for (const c of result.toolCalls) {
      if (!c.id || !c.name || !c.arguments || c.arguments.length > 1_048_576) throw new Error('模型返回的工具调用不完整');
      if (callIds.has(c.id)) throw new Error('模型返回了重复的工具调用 ID');
      callIds.add(c.id);
      let parsed: unknown;
      try { parsed = JSON.parse(c.arguments); } catch { throw new Error('模型返回的工具参数不是有效 JSON'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型工具参数必须是 JSON 对象');
    }
    if (anthropicContent) result.anthropicOutput = anthropicContent.finish();
    if (!result.text.trim() && !result.toolCalls.length) throw new Error('模型未返回可用文字或工具调用，请检查模型与协议配置');
    return result;
  }
}
