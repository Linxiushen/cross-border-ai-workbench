import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentRuntimeChoice } from './env';

afterEach(() => vi.unstubAllEnvs());

describe('platform agent runtime configuration', () => {
  it('selects only implemented platform runtimes', () => {
    expect(agentRuntimeChoice('mock')).toBe('mock');
    expect(agentRuntimeChoice('anthropic')).toBe('anthropic');
    expect(agentRuntimeChoice('')).toBe('mock');
  });
  it.each(['openai', 'gateway', 'typo'])('rejects %s before any silent mock fallback', (value) => {
    vi.stubEnv('AGENT_RUNTIME', value);
    expect(() => agentRuntimeChoice()).toThrow(/configure a model gateway connection/);
  });
});
