import { reserveToolCallBatch, runAgentLoop, runToolBatch, validateToolBatch } from './agent-loop';
import type { HarnessBudget } from './budget';
import type { HarnessObserver } from './lifecycle';

type MaybePromise<T> = T | Promise<T>;
export interface HarnessToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
}
export type HarnessMessage =
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly toolCalls?: readonly HarnessToolCall[] }
  | { readonly role: 'tool'; readonly content: string; readonly toolCallId: string };
export interface HarnessToolDescription {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
    readonly [keyword: string]: unknown;
  };
}
export interface HarnessExecutionContext {
  readonly callId: string;
  readonly signal: AbortSignal;
}
export interface HarnessWriteRequest extends HarnessExecutionContext {
  readonly name: string;
  readonly args: unknown;
}
export interface HarnessTool extends HarnessToolDescription {
  readonly effect: 'read' | 'write';
  prepare(raw: unknown): { args: unknown; run(context: HarnessExecutionContext): MaybePromise<unknown> };
}
/** Pair the runtime parser and executor while keeping differently typed tools in one registry. */
export function defineHarnessTool<T>(definition: HarnessToolDescription & {
  effect: 'read' | 'write';
  parseArgs: (value: unknown) => T;
  execute: (args: T, context: HarnessExecutionContext) => MaybePromise<unknown>;
}): HarnessTool {
  const { name, description, inputSchema, effect, parseArgs, execute } = definition;
  return Object.freeze({
    name, description, inputSchema, effect,
    prepare(raw: unknown) {
      const args = parseArgs(raw);
      return { args, run: (context: HarnessExecutionContext) => execute(args, context) };
    },
  });
}
export interface HarnessModelInput {
  readonly step: number;
  readonly messages: readonly HarnessMessage[];
  readonly tools: readonly HarnessToolDescription[];
  readonly signal: AbortSignal;
  /** Transient provider state for this run. Only the matching assistant turn can replay it. */
  readonly privateStateFor: (message: HarnessMessage) => unknown;
}
export interface HarnessModelTurn {
  readonly text: string;
  readonly toolCalls?: readonly HarnessToolCall[];
  readonly privateState?: unknown;
}
export type HarnessModel = (input: HarnessModelInput) => MaybePromise<HarnessModelTurn>;
export interface HarnessSessionOptions {
  messages: readonly HarnessMessage[];
  model: HarnessModel;
  tools?: readonly HarnessTool[];
  maxSteps?: number;
  budget?: HarnessBudget;
  signal?: AbortSignal;
  onEvent?: HarnessObserver;
  authorizeWrite?: (request: HarnessWriteRequest) => MaybePromise<boolean>;
  /** May summarize earlier user text. Retain complete tool exchanges and forward signal to I/O. */
  projectContext?: (transcript: readonly HarnessMessage[], step: number, signal: AbortSignal) => MaybePromise<readonly HarnessMessage[]>;
  /** UTF-8 bytes including the JSON envelope, default 16 KiB, supported 64 B to 1 MiB. */
  maxToolResultBytes?: number;
}
export interface HarnessSessionResult {
  readonly kind: 'finished' | 'max_steps' | 'budget_exhausted';
  readonly text: string;
  readonly transcript: readonly HarnessMessage[];
}

function copyCall(call: HarnessToolCall): HarnessToolCall {
  if (typeof call.name !== 'string' || !call.name.trim() || typeof call.arguments !== 'string') {
    throw new TypeError('Invalid tool call');
  }
  return Object.freeze({ id: call.id, name: call.name, arguments: call.arguments });
}
function copyMessage(message: HarnessMessage): HarnessMessage {
  if (typeof message?.content !== 'string') throw new TypeError('Invalid message content');
  const { role, content } = message;
  if (role === 'user') return Object.freeze({ role, content });
  if (role === 'assistant') {
    const calls = message.toolCalls;
    if (calls !== undefined && !validateToolBatch(calls)) throw new Error('Invalid tool call batch');
    return calls?.length
      ? Object.freeze({ role, content, toolCalls: Object.freeze(calls.map(copyCall)) })
      : Object.freeze({ role, content });
  }
  if (role === 'tool' && typeof message.toolCallId === 'string' && message.toolCallId.trim()) {
    return Object.freeze({ role, content, toolCallId: message.toolCallId });
  }
  throw new TypeError('Invalid session message');
}

/** A provider must receive every observation for a retained assistant tool turn. */
function validateExchanges(messages: readonly HarnessMessage[]): Set<string> {
  const seen = new Set<string>();
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!pending.delete(message.toolCallId)) throw new Error('Unmatched tool observation');
      continue;
    }
    if (pending.size) throw new Error('Incomplete tool exchange');
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      if (seen.has(call.id)) throw new Error('Repeated tool call ID');
      seen.add(call.id);
      pending.add(call.id);
    }
  }
  if (pending.size) throw new Error('Incomplete tool exchange');
  return seen;
}

const failure = (error: string) => JSON.stringify({ ok: false, error });
const utf8 = new TextEncoder();

/** Stop waiting for the host on cancellation. Dispatched I/O still needs the signal to stop its work. */
async function awaitHost<T>(signal: AbortSignal, run: () => MaybePromise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    // Dispatch synchronously so a reserved model call cannot be cancelled in a queue before it starts.
    const pending = new Promise<T>(resolve => resolve(run()));
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function encodeResult(value: unknown, limit: number): string {
  // Fail early on very large arrays, strings and nested objects before materializing
  // their entire JSON. The UTF-8 measurement below enforces the exact wire limit.
  const tooLarge = Symbol();
  let lowerBound = 0;
  try {
    const content = JSON.stringify({ ok: true, value }, function (this: unknown, key, item: unknown) {
      lowerBound += (Array.isArray(this) ? 0 : key.length) + (typeof item === 'string' ? item.length : 1);
      if (lowerBound > limit) throw tooLarge;
      if (item === undefined || typeof item === 'symbol' || typeof item === 'function'
          || (typeof item === 'number' && !Number.isFinite(item))) throw new TypeError();
      if (item && typeof item === 'object' && !Array.isArray(item) && Object.prototype.toString.call(item) !== '[object Object]') {
        throw new TypeError();
      }
      return item;
    });
    return utf8.encode(content).length <= limit ? content : failure('result_too_large');
  } catch (error) {
    return failure(error === tooLarge ? 'result_too_large' : 'result_not_serializable');
  }
}
async function executeCall(
  call: HarnessToolCall, registry: ReadonlyMap<string, HarnessTool>, options: HarnessSessionOptions,
  signal: AbortSignal, limit: number,
): Promise<HarnessMessage> {
  const observation = (content: string): HarnessMessage => Object.freeze({ role: 'tool', toolCallId: call.id, content });
  const tool = registry.get(call.name);
  if (!tool) return observation(failure('unknown_tool'));
  let prepared: ReturnType<HarnessTool['prepare']>;
  try {
    const raw: unknown = JSON.parse(call.arguments);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError();
    prepared = tool.prepare(raw);
  } catch {
    return observation(failure('invalid_arguments'));
  }
  const context = Object.freeze({ callId: call.id, signal });
  if (tool.effect === 'write') {
    let approved = false;
    try {
      approved = await awaitHost(signal, () => options.authorizeWrite?.({ ...context, name: tool.name, args: prepared.args })) === true;
    } catch {
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    if (!approved) return observation(failure('write_denied'));
  }
  signal.throwIfAborted();
  try {
    const value = await awaitHost(signal, () => prepared.run(context));
    signal.throwIfAborted();
    return observation(encodeResult(value, limit));
  } catch {
    signal.throwIfAborted();
    return observation(failure('tool_failed'));
  }
}

export async function runToolSession(options: HarnessSessionOptions): Promise<HarnessSessionResult> {
  const signal = options.signal ?? new AbortController().signal;
  const limit = options.maxToolResultBytes ?? 16 * 1024;
  const registry = new Map<string, HarnessTool>();
  const descriptions: HarnessToolDescription[] = [];
  let transcript: HarnessMessage[] = [];
  let seen: Set<string>;
  function initialize() {
    if (!Number.isSafeInteger(limit) || limit < 64 || limit > 1024 * 1024) throw new RangeError('Invalid tool result byte limit');
    for (const tool of options.tools ?? []) {
      if (!tool.name?.trim() || registry.has(tool.name) || !['read', 'write'].includes(tool.effect)
          || tool.inputSchema?.type !== 'object' || !tool.inputSchema.properties || typeof tool.prepare !== 'function') {
        throw new TypeError('Invalid or duplicate tool registration');
      }
      // Copy execution policy at registration, before the first await.
      registry.set(tool.name, { ...tool, prepare: tool.prepare.bind(tool) });
      descriptions.push({ name: tool.name, description: tool.description, inputSchema: structuredClone(tool.inputSchema) });
    }
    transcript = options.messages.map(copyMessage);
    seen = validateExchanges(transcript);
  }
  const privateTurns = new WeakMap<HarnessMessage, unknown>();
  const assistantByCall = new Map<string, Extract<HarnessMessage, { role: 'assistant' }>>();
  const privateStateFor = (message: HarnessMessage): unknown => {
    if (privateTurns.has(message)) return privateTurns.get(message);
    if (message.role !== 'assistant' || !message.toolCalls?.length) return undefined;
    const original = assistantByCall.get(message.toolCalls[0].id);
    if (original?.content === message.content && original.toolCalls?.length === message.toolCalls.length
        && message.toolCalls.every((call, i) => {
          const previous = original.toolCalls![i];
          return call.id === previous.id && call.name === previous.name && call.arguments === previous.arguments;
        })) return privateTurns.get(original);
    return undefined;
  };
  let messages: readonly HarnessMessage[];
  const result = await runAgentLoop<'finished' | 'budget_exhausted'>({
    maxSteps: options.maxSteps ?? 8, signal, onEvent: options.onEvent, initialize,
    modelBudget: options.budget ? { shared: options.budget, exhaustedValue: 'budget_exhausted' } : undefined,
    prepareStep(step) {
      const history = Object.freeze([...transcript]);
      messages = history;
      const { projectContext } = options;
      if (!projectContext) return;
      return awaitHost(signal, () => projectContext(history, step, signal)).then(projected => {
        if (projected === history) return;
        messages = Object.freeze(projected.map(copyMessage));
        // Restored tool IDs remain reserved even if a later context projection drops that exchange.
        for (const id of validateExchanges(messages)) seen.add(id);
      });
    },
    async step(step) {
      const turn = await awaitHost(signal, () => options.model({ step, messages, tools: structuredClone(descriptions), signal, privateStateFor }));
      signal.throwIfAborted();
      const assistant = copyMessage({ role: 'assistant', content: turn.text, toolCalls: turn.toolCalls });
      if (assistant.role !== 'assistant') throw new TypeError('Invalid model turn');
      const calls = assistant.toolCalls;
      // Preflight the whole batch before its first side effect.
      if (calls && !reserveToolCallBatch(calls, seen)) throw new Error('Repeated tool call ID');
      transcript.push(assistant);
      if (!calls?.length) return { kind: 'finish', value: 'finished' };
      if (turn.privateState !== undefined) {
        privateTurns.set(assistant, turn.privateState);
        assistantByCall.set(calls[0].id, assistant);
      }
      return { kind: 'tools', execute: async () => {
        const observations = await runToolBatch(calls, 'sequential', signal, call => executeCall(call, registry, options, signal, limit));
        transcript.push(...observations);
      } };
    },
  });
  const kind = result.kind === 'finished' ? result.value : 'max_steps';
  const last = transcript.at(-1);
  return { kind, text: kind === 'finished' && last?.role === 'assistant' ? last.content : '', transcript: Object.freeze(transcript) };
}
