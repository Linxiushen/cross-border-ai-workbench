import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateModelConnectionDto } from './model-gateway.dto';

describe('model capability configuration validation', () => {
  it.each([false, true])('accepts an explicit boolean thinking toggle and maximum reasoning effort: %s', async (enableThinking) => {
    const input = plainToInstance(UpdateModelConnectionDto, { modelConfigs: [{ modelId: 'route', enableThinking, reasoningEffort: 'max', maxInputTokens: 9000, outputTokenParameter: 'max_completion_tokens' }] });
    expect(await validate(input)).toEqual([]);
  });

  it.each([
    { enableThinking: 'false' }, { reasoningEffort: 'automatic' },
    { maxInputTokens: 127 }, { maxInputTokens: 2_000_001 }, { maxInputTokens: 8192.5 },
  ])('rejects malformed per-model settings: %j', async (settings) => {
    const input = plainToInstance(UpdateModelConnectionDto, { modelConfigs: [{ modelId: 'route', ...settings }] });
    expect((await validate(input)).length).toBeGreaterThan(0);
  });
});
