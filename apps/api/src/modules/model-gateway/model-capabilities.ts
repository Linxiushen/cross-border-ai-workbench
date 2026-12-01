/** Persisted inside TenantModelConnection.models; legacy string entries remain valid. */
export interface ModelCapabilitySettings {
  toolCalling?: boolean;
  vision?: boolean;
  contextWindowTokens?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** Explicit Bailian Chat thinking toggle; omitted means provider default. */
  enableThinking?: boolean;
  supportsTemperature?: boolean;
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens';
}

export interface GatewayModelRecord {
  id: string;
  capabilities?: ModelCapabilitySettings;
  providerCapabilities?: ModelCapabilitySettings;
  toolProbe?: { status: 'passed' | 'failed'; testedAt: string };
}

export interface ModelCapabilities extends Omit<ModelCapabilitySettings, 'toolCalling' | 'vision'> {
  toolCalling: boolean | null;
  vision: boolean | null;
  toolCallingVerified: boolean;
  toolProbeStatus: 'untested' | 'passed' | 'failed';
}

export function gatewayModelRecords(value: unknown): GatewayModelRecord[] {
  if (!Array.isArray(value)) return [];
  const records = new Map<string, GatewayModelRecord>();
  for (const item of value.slice(0, 1000)) {
    const id = typeof item === 'string' ? item : item?.id;
    if (typeof id !== 'string' || !id.trim() || id.length > 200) continue;
    const record: GatewayModelRecord = { id: id.trim() };
    if (item && typeof item === 'object') {
      record.capabilities = safeCapabilitySettings(item.capabilities);
      record.providerCapabilities = safeCapabilitySettings(item.providerCapabilities);
      if (['passed', 'failed'].includes(item.toolProbe?.status) && typeof item.toolProbe.testedAt === 'string' && Number.isFinite(Date.parse(item.toolProbe.testedAt))) {
        record.toolProbe = { status: item.toolProbe.status, testedAt: item.toolProbe.testedAt };
      }
    }
    records.set(record.id, record);
  }
  return [...records.values()];
}

export function safeCapabilitySettings(value: unknown): ModelCapabilitySettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const out: ModelCapabilitySettings = {};
  for (const key of ['toolCalling', 'vision', 'supportsTemperature', 'enableThinking'] as const) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  for (const key of ['contextWindowTokens', 'maxInputTokens', 'maxOutputTokens'] as const) {
    const n = input[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= (key === 'contextWindowTokens' ? 2048 : 128) && n <= 2_000_000) out[key] = n;
  }
  if (['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(input.reasoningEffort as string)) out.reasoningEffort = input.reasoningEffort as ModelCapabilitySettings['reasoningEffort'];
  if (['max_tokens', 'max_completion_tokens'].includes(input.outputTokenParameter as string)) out.outputTokenParameter = input.outputTokenParameter as ModelCapabilitySettings['outputTokenParameter'];
  return out;
}

export function effectiveModelCapabilities(record?: GatewayModelRecord): ModelCapabilities {
  const settings = { ...record?.providerCapabilities, ...record?.capabilities };
  return {
    ...settings,
    toolCalling: record?.toolProbe?.status === 'passed' ? true : settings.toolCalling ?? null,
    vision: settings.vision ?? null,
    toolCallingVerified: record?.toolProbe?.status === 'passed',
    toolProbeStatus: record?.toolProbe?.status ?? 'untested',
  };
}

/** Read explicit provider metadata only. A model name is never capability evidence. */
export function providerModelCapabilities(item: unknown): ModelCapabilitySettings {
  if (!item || typeof item !== 'object') return {};
  const model = item as Record<string, any>;
  const out = safeCapabilitySettings({
    toolCalling: model.supports_function_calling,
    vision: model.supports_vision,
    contextWindowTokens: model.context_length ?? model.max_input_tokens,
    maxInputTokens: model.max_input_tokens,
    maxOutputTokens: model.top_provider?.max_completion_tokens ?? model.max_output_tokens,
  });
  if (Array.isArray(model.supported_parameters)) {
    out.toolCalling = model.supported_parameters.includes('tools');
    out.supportsTemperature = model.supported_parameters.includes('temperature');
    if (model.supported_parameters.includes('max_completion_tokens')) out.outputTokenParameter = 'max_completion_tokens';
    else if (model.supported_parameters.includes('max_tokens')) out.outputTokenParameter = 'max_tokens';
  }
  if (Array.isArray(model.architecture?.input_modalities)) out.vision = model.architecture.input_modalities.includes('image');
  if (Array.isArray(model.capabilities)) {
    out.toolCalling = model.capabilities.includes('tools');
    out.vision = model.capabilities.includes('vision');
  }
  return out;
}

export function gatewayGenerationParameters(
  protocol: string, source: string | undefined, capabilities: Partial<ModelCapabilities> | undefined, outputTokens: number,
): Record<string, unknown> {
  const max = Math.min(outputTokens, capabilities?.maxOutputTokens ?? outputTokens);
  if (protocol === 'anthropic_messages') return { max_tokens: max };
  if (protocol === 'openai_responses') return {
    max_output_tokens: max,
    ...(capabilities?.reasoningEffort ? { reasoning: { effort: capabilities.reasoningEffort } } : {}),
    // Explicit opt-in also supports older stateless Responses implementations.
    ...(capabilities?.reasoningEffort && capabilities.reasoningEffort !== 'none' ? { include: ['reasoning.encrypted_content'] } : {}),
  };
  return {
    [capabilities?.outputTokenParameter ?? (source === 'openai' ? 'max_completion_tokens' : 'max_tokens')]: max,
    ...(capabilities?.reasoningEffort ? source === 'openrouter' ? { reasoning: { effort: capabilities.reasoningEffort } } : { reasoning_effort: capabilities.reasoningEffort } : {}),
    ...(source === 'deepseek' ? { thinking: { type: 'disabled' } } : {}),
    ...(isBailianSource(source) && typeof capabilities?.enableThinking === 'boolean' ? { enable_thinking: capabilities.enableThinking } : {}),
  };
}

/** Explicit connection sources, never guessed from model aliases or hostnames. */
export function isBailianSource(source?: string): boolean {
  return ['dashscope', 'aliyun', 'bailian'].includes(source?.trim().toLowerCase() ?? '');
}
