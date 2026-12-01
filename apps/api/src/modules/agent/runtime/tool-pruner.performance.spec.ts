import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolPrunerService } from './tool-pruner.service';
import { MCPToolDefinition } from '../../../mcp/mcp.types';

const definitions: MCPToolDefinition[] = Array.from({ length: 9 }, (_, index) => ({
  name: `tool_${index}`, description: `Capability ${index}`, input_schema: { type: 'object', properties: {} },
}));

describe('ToolPrunerService preparation', () => {
  beforeEach(() => { vi.stubEnv('AGENT_TOOL_PRUNE', 'true'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('starts query and cold tool embeddings together and coalesces concurrent tool refreshes', async () => {
    const pendingVectors = new Map<string, (vector: number[]) => void>();
    const embedding = {
      embed: vi.fn((text: string) => new Promise<number[]>((resolve) => { pendingVectors.set(text, resolve); })),
      cosineSimilarity: (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1],
    };
    const pruner = new ToolPrunerService(undefined, embedding as any);
    const first = pruner.selectRelevant('first query', definitions);
    const second = pruner.selectRelevant('second query', definitions);
    expect(embedding.embed).toHaveBeenCalledTimes(11); // 2 queries + 9 shared tools.
    expect(pendingVectors.has('first query')).toBe(true);
    expect(pendingVectors.has('second query')).toBe(true);
    for (const definition of definitions) expect(pendingVectors.has(`${definition.name}: ${definition.description}`)).toBe(true);
    for (const [text, resolve] of pendingVectors) resolve(text.startsWith('tool_') && !text.startsWith('tool_7:') ? [0, 1] : [1, 0]);
    const results = await Promise.all([first, second]);
    for (const result of results) expect(result.map((definition) => definition.name)).toContain('tool_7');
  });

  it('refreshes changed descriptions without reusing another tenant tool with the same name', async () => {
    const embedding = { embed: vi.fn(async () => [1]), cosineSimilarity: () => 1 };
    const pruner = new ToolPrunerService(undefined, embedding as any);
    await pruner.selectRelevant('query one', definitions);
    await pruner.selectRelevant('query two', [{ ...definitions[0], description: 'Different tenant capability' }, ...definitions.slice(1)]);
    expect(embedding.embed).toHaveBeenCalledTimes(12); // 2 queries + 9 originals + 1 changed definition.
    expect(embedding.embed).toHaveBeenCalledWith('tool_0: Different tenant capability');
    await pruner.selectRelevant('query three', definitions);
    expect(embedding.embed).toHaveBeenCalledTimes(13); // The original remains cached independently.
  });

  it('retries a failed shared refresh on the next request', async () => {
    let attempts = 0;
    const embedding = {
      embed: vi.fn(async (text: string) => {
        if (text.startsWith('tool_0:') && ++attempts === 1) throw new Error('temporary embedding failure');
        return [1];
      }),
      cosineSimilarity: () => 1,
    };
    const pruner = new ToolPrunerService(undefined, embedding as any);
    await pruner.selectRelevant('query one', definitions);
    await pruner.selectRelevant('query two', definitions);
    expect(attempts).toBe(2);
  });
});
