import { describe, expect, it } from 'vitest';
import { gatewayUrl } from './gateway-url';

describe('provider URL compatibility', () => {
  it('preserves the Google OpenAI compatibility path instead of inserting a second API version', () => {
    expect(gatewayUrl('https://generativelanguage.googleapis.com/v1beta/openai/', 'chat/completions')).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  });
  it('supports Responses on a versioned endpoint and the existing unversioned proxy convention', () => {
    expect(gatewayUrl('https://api.openai.com/v1', 'responses')).toBe('https://api.openai.com/v1/responses');
    expect(gatewayUrl('https://proxy.example/api', 'responses')).toBe('https://proxy.example/api/v1/responses');
  });
});
