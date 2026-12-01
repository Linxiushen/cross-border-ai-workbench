import { createProviderState } from './provider-state';
import type { HarnessMessage, HarnessModel, HarnessModelInput } from './tool-session';

/** The public message fields read from @earendil-works/pi-ai 1.5.2. SDK-specific fields stay opaque. */
interface PiAssistant {
  readonly role: 'assistant';
  readonly stopReason: string;
  readonly content: readonly (
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'thinking' }
    | { readonly type: 'toolCall'; readonly id: string; readonly name: string; readonly arguments: object; readonly argumentsError?: string }
  )[];
}
interface PiModelIdentity { readonly api: string; readonly provider: string; readonly id: string }
type PiCompletion = (...args: never[]) => Promise<PiAssistant>;

function observationFailed(content: string): boolean {
  try { return JSON.parse(content)?.ok === false; } catch { return false; }
}

function replay(input: HarnessModelInput, model: PiModelIdentity, readNative: (token: unknown) => PiAssistant | undefined): object[] {
  const names = new Map<string, string>();
  return input.messages.map((message: HarnessMessage) => {
    const timestamp = Date.now();
    if (message.role === 'user') return { role: 'user', content: message.content, timestamp };
    if (message.role === 'tool') {
      const toolName = names.get(message.toolCallId);
      if (!toolName) throw new Error('Missing Pi tool call for observation');
      return {
        role: 'toolResult', toolCallId: message.toolCallId, toolName, timestamp,
        content: [{ type: 'text', text: message.content }], isError: observationFailed(message.content),
      };
    }
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
    const native = readNative(input.privateStateFor(message));
    if (native) return native;
    // Imported or routed turns use the public exchange in the receiving model's format.
    const content: object[] = message.content ? [{ type: 'text', text: message.content }] : [];
    for (const call of message.toolCalls ?? []) {
      content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: JSON.parse(call.arguments) });
    }
    return {
      role: 'assistant', content,
      api: model.api, provider: model.provider, model: model.id, timestamp, stopReason: message.toolCalls?.length ? 'toolUse' : 'stop',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
  });
}

/** Pass the SDK's completeSimple function (or a bound Models.completeSimple) and its concrete model. */
export function createPiModel<Complete extends PiCompletion>(
  config: {
    model: Parameters<Complete>[0] & PiModelIdentity;
    completeSimple: Complete;
    options?: Omit<NonNullable<Parameters<Complete>[2]>, 'signal'>;
    systemPrompt?: string;
  },
): HarnessModel {
  const nativeTurns = createProviderState<PiAssistant>();
  const { completeSimple, systemPrompt } = config;
  const model: PiModelIdentity = Object.assign({}, config.model);
  const options = { ...config.options };
  return async (input) => {
    input.signal.throwIfAborted();
    const context = {
      systemPrompt, messages: replay(input, model, nativeTurns.read),
      tools: input.tools.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema })),
    };
    let result: PiAssistant;
    try {
      // The caller supplies the concrete SDK types. Only this invocation crosses that optional boundary.
      result = await Reflect.apply(completeSimple as Function, undefined, [
        model, context, { ...options, signal: input.signal },
      ]);
    } catch {
      input.signal.throwIfAborted();
      throw new Error('Pi model request failed');
    }
    input.signal.throwIfAborted();
    if (result.stopReason !== 'stop' && result.stopReason !== 'toolUse') throw new Error('Pi model turn did not complete');
    const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('');
    const calls = result.content.filter(block => block.type === 'toolCall');
    if ((result.stopReason === 'toolUse') !== (calls.length > 0) || calls.some(call => call.argumentsError !== undefined)) {
      throw new Error('Invalid Pi tool turn');
    }
    return {
      text,
      toolCalls: calls.map(call => ({ id: call.id, name: call.name, arguments: JSON.stringify(call.arguments) })),
      privateState: calls.length ? nativeTurns.store(result) : undefined,
    };
  };
}
