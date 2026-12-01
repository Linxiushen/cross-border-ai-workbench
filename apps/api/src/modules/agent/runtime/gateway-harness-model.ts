import { createProviderState } from '../harness/provider-state';
import type { HarnessMessage, HarnessModel } from '../harness/tool-session';
import { gatewayAssistantMessage, type GatewayLlmTransport, type GatewayMessage, type GatewayTarget } from './gateway-llm.transport';

/** Use the workstation's existing authentication, model capabilities and SSE transport in a portable session. */
export function createGatewayHarnessModel(
  transport: Pick<GatewayLlmTransport, 'complete'>,
  target: GatewayTarget,
  options: { system: string; onText?: (text: string) => void; outputTokens?: number },
): HarnessModel {
  const nativeTurns = createProviderState<GatewayMessage>();
  const connection = { ...target, capabilities: target.capabilities && { ...target.capabilities } };
  const { system, onText = () => {}, outputTokens } = options;
  return async ({ messages, tools, signal, privateStateFor }) => {
    const replay = (message: HarnessMessage): GatewayMessage => {
      if (message.role !== 'assistant') return { ...message };
      const native = nativeTurns.read(privateStateFor(message));
      return native ?? { role: 'assistant', content: message.content, toolCalls: message.toolCalls?.map(call => ({ ...call })) };
    };
    const definitions = tools.map(tool => ({
      name: tool.name, description: tool.description,
      input_schema: { ...tool.inputSchema, required: tool.inputSchema.required ? [...tool.inputSchema.required] : undefined },
    }));
    const answer = await transport.complete(connection, system, messages.map(replay), definitions, signal, onText, { outputTokens });
    if (answer.truncated) throw new Error('Incomplete gateway model turn: output token limit reached');
    return { text: answer.text, toolCalls: answer.toolCalls,
      privateState: answer.toolCalls.length ? nativeTurns.store(gatewayAssistantMessage(answer)) : undefined };
  };
}
