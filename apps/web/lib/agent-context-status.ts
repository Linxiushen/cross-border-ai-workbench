export interface ContextWindowStatus {
  estimatedInputTokens: number;
  inputLimitTokens: number;
  omittedTurns: number;
  historyTruncated?: boolean;
  compactedToolResults: number;
  omittedEvidence: number;
}

/** Optional telemetry must never turn a malformed event into an assistant message. */
export function decodeContextWindowEvent(event: unknown): ContextWindowStatus | null {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'context_window') return null;
  const data = event as Record<string, unknown>;
  const keys: Array<keyof ContextWindowStatus> = ['estimatedInputTokens', 'inputLimitTokens', 'omittedTurns', 'compactedToolResults', 'omittedEvidence'];
  if (keys.some((key) => typeof data[key] !== 'number' || !Number.isSafeInteger(data[key]) || data[key] < 0)) return null;
  if ((data.inputLimitTokens as number) === 0 || (data.historyTruncated !== undefined && typeof data.historyTruncated !== 'boolean')) return null;
  return {
    estimatedInputTokens: data.estimatedInputTokens as number,
    inputLimitTokens: data.inputLimitTokens as number,
    omittedTurns: data.omittedTurns as number,
    ...(data.historyTruncated === true ? { historyTruncated: true } : {}),
    compactedToolResults: data.compactedToolResults as number,
    omittedEvidence: data.omittedEvidence as number,
  };
}

export function hasContextReduction(status: ContextWindowStatus | null): status is ContextWindowStatus {
  return !!status && (status.historyTruncated === true || status.omittedTurns > 0 || status.compactedToolResults > 0 || status.omittedEvidence > 0);
}
