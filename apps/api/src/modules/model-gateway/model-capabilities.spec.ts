import { describe, expect, it } from 'vitest';
import { effectiveModelCapabilities, gatewayGenerationParameters, gatewayModelRecords, providerModelCapabilities } from './model-capabilities';

describe('gateway model capability evidence', () => {
  it('keeps legacy model identifiers unknown instead of claiming every model supports tools', () => {
    const records = gatewayModelRecords(['gpt-like-alias', 'qwen-tool-looking-name', { id: 'bad', capabilities: { toolCalling: 'yes', contextWindowTokens: -1 } }]);
    expect(records).toHaveLength(3);
    for (const record of records) expect(effectiveModelCapabilities(record)).toMatchObject({ toolCalling: null, vision: null, toolCallingVerified: false, toolProbeStatus: 'untested' });
  });

  it('reads explicit OpenRouter and LiteLLM metadata and keeps capability declarations separate from verification', () => {
    const capabilities = providerModelCapabilities({ id: 'provider/model', supported_parameters: ['tools', 'max_completion_tokens'], architecture: { input_modalities: ['text', 'image'] }, context_length: 128000, top_provider: { max_completion_tokens: 8192 } });
    expect(effectiveModelCapabilities({ id: 'provider/model', providerCapabilities: capabilities })).toEqual({
      toolCalling: true, vision: true, supportsTemperature: false, outputTokenParameter: 'max_completion_tokens', contextWindowTokens: 128000, maxOutputTokens: 8192,
      toolCallingVerified: false, toolProbeStatus: 'untested',
    });
    expect(providerModelCapabilities({ supports_function_calling: false, max_input_tokens: 8192, max_output_tokens: 1024 })).toEqual({ toolCalling: false, contextWindowTokens: 8192, maxInputTokens: 8192, maxOutputTokens: 1024 });
    expect(providerModelCapabilities({ capabilities: ['completion', 'vision'] })).toEqual({ toolCalling: false, vision: true });
  });

  it('uses explicit configuration over provider declarations and invalid probe evidence cannot verify a model', () => {
    const [record] = gatewayModelRecords([{ id: 'alias', providerCapabilities: { toolCalling: false, vision: false }, capabilities: { toolCalling: true }, toolProbe: { status: 'passed', testedAt: 'invalid' } }]);
    expect(effectiveModelCapabilities(record)).toMatchObject({ toolCalling: true, vision: false, toolCallingVerified: false });
    expect(effectiveModelCapabilities({ ...record, toolProbe: { status: 'failed', testedAt: new Date().toISOString() } })).toMatchObject({ toolCalling: true, toolCallingVerified: false, toolProbeStatus: 'failed' });
  });

  it('maps output and reasoning parameters to each protocol without adding unsupported sampling parameters', () => {
    expect(gatewayGenerationParameters('openai_chat_completions', 'openai', { maxOutputTokens: 512, reasoningEffort: 'low', supportsTemperature: false }, 4096)).toEqual({ max_completion_tokens: 512, reasoning_effort: 'low' });
    expect(gatewayGenerationParameters('openai_chat_completions', 'custom', { outputTokenParameter: 'max_completion_tokens' }, 1024)).toEqual({ max_completion_tokens: 1024 });
    expect(gatewayGenerationParameters('openai_responses', 'openai', { reasoningEffort: 'minimal' }, 1024)).toEqual({ max_output_tokens: 1024, reasoning: { effort: 'minimal' }, include: ['reasoning.encrypted_content'] });
    expect(gatewayGenerationParameters('openai_chat_completions', 'openrouter', { reasoningEffort: 'low' }, 1024)).toEqual({ max_tokens: 1024, reasoning: { effort: 'low' } });
    expect(gatewayGenerationParameters('anthropic_messages', 'anthropic', { reasoningEffort: 'high' }, 1024)).toEqual({ max_tokens: 1024 });
  });

  it.each(['dashscope', 'aliyun', 'bailian'])('maps an explicit thinking toggle only for Bailian Chat source %s', (source) => {
    expect(gatewayGenerationParameters('openai_chat_completions', source, { enableThinking: false, outputTokenParameter: 'max_completion_tokens' }, 512)).toEqual({ max_completion_tokens: 512, enable_thinking: false });
    expect(gatewayGenerationParameters('openai_chat_completions', source, { enableThinking: true, reasoningEffort: 'max' }, 512)).toEqual({ max_tokens: 512, enable_thinking: true, reasoning_effort: 'max' });
    expect(gatewayGenerationParameters('openai_chat_completions', source, undefined, 512)).not.toHaveProperty('enable_thinking');
  });

  it('does not leak Bailian extensions into other sources or protocols and retains validated false settings', () => {
    expect(gatewayGenerationParameters('openai_chat_completions', 'custom', { enableThinking: false }, 512)).toEqual({ max_tokens: 512 });
    expect(gatewayGenerationParameters('openai_responses', 'dashscope', { enableThinking: false }, 512)).toEqual({ max_output_tokens: 512 });
    expect(gatewayGenerationParameters('anthropic_messages', 'dashscope', { enableThinking: true }, 512)).toEqual({ max_tokens: 512 });
    const [record] = gatewayModelRecords([{ id: 'route', capabilities: { enableThinking: false, reasoningEffort: 'max', maxInputTokens: 16000 } }]);
    expect(effectiveModelCapabilities(record)).toMatchObject({ enableThinking: false, reasoningEffort: 'max', maxInputTokens: 16000 });
  });
});
