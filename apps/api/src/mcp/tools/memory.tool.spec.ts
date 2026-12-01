import { describe, expect, it, vi } from 'vitest';
import { MemoryRecallTool, MemorySaveTool } from './memory.tool';
import { MCPToolContext } from '../mcp.types';

const ctx: MCPToolContext = { tenantId: 'tenant-a', userId: 'user-a' };
const memories = [
  { id: 'own-brand', tenantId: 'tenant-a', userId: 'user-a', key: 'brand', value: 'OWN BRAND', category: 'brand', embedding: [1, 0] },
  { id: 'own-market', tenantId: 'tenant-a', userId: 'user-a', key: 'market', value: 'OWN MARKET', category: 'market', embedding: [1, 0] },
  { id: 'colleague-brand', tenantId: 'tenant-a', userId: 'user-b', key: 'brand', value: 'COLLEAGUE PRIVATE', category: 'brand', embedding: [1, 0] },
  { id: 'legacy-brand', tenantId: 'tenant-a', userId: null, key: 'brand', value: 'UNASSIGNED PRIVATE', category: 'brand', embedding: [1, 0] },
  { id: 'other-brand', tenantId: 'tenant-b', userId: 'user-a', key: 'brand', value: 'OTHER TENANT PRIVATE', category: 'brand', embedding: [1, 0] },
];

const create = () => {
  const prisma = {
    userMemory: {
      findMany: vi.fn(async ({ where }: any) => memories.filter((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof typeof row] === value))),
    },
  };
  const embed = { embed: vi.fn().mockResolvedValue([1, 0]), cosineSimilarity: vi.fn().mockReturnValue(1) };
  return { prisma, embed, tool: new MemoryRecallTool(prisma as any, embed as any) };
};

describe('MemoryRecallTool private ownership', () => {
  it.each([
    { name: 'all memories', input: {}, expected: ['OWN BRAND', 'OWN MARKET'] },
    { name: 'exact key', input: { key: 'brand' }, expected: ['OWN BRAND'] },
    { name: 'category', input: { category: 'brand' }, expected: ['OWN BRAND'] },
    { name: 'semantic recall', input: { search: 'brand', top_k: 20 }, expected: ['OWN BRAND', 'OWN MARKET'] },
    { name: 'semantic recall within a category', input: { search: 'brand', category: 'brand', top_k: 20 }, expected: ['OWN BRAND'] },
  ])('only returns the caller\'s $name in outputs and artifacts', async ({ input, expected }) => {
    const { tool, prisma } = create();
    const result = await tool.execute(input, ctx);
    expect(result.output.items.map((item: any) => item.value)).toEqual(expected);
    const serialized = JSON.stringify(result);
    for (const privateValue of ['COLLEAGUE PRIVATE', 'UNASSIGNED PRIVATE', 'OTHER TENANT PRIVATE']) {
      expect(serialized).not.toContain(privateValue);
    }
    expect(prisma.userMemory.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-a', userId: 'user-a' }),
    }));
  });

  it('returns no exact-key record when only a colleague has that memory', async () => {
    const { tool } = create();
    const result = await tool.execute({ key: 'brand' }, { ...ctx, userId: 'user-without-memory' });
    expect(result.output).toMatchObject({ count: 0, items: [] });
    expect(result.artifacts?.[0].text).toBe('（无记录）');
  });
});

describe('MemorySaveTool cancellation before persistence', () => {
  it('does not embed or write an already canceled memory', async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error('save canceled'));
    const prisma = { userMemory: { upsert: vi.fn() } };
    const embed = { embed: vi.fn() };
    const tool = new MemorySaveTool(prisma as any, embed as any);
    await expect(tool.execute({ key: 'brand', value: 'Own Brand' }, { ...ctx, signal: ctrl.signal })).rejects.toThrow('save canceled');
    expect(embed.embed).not.toHaveBeenCalled();
    expect(prisma.userMemory.upsert).not.toHaveBeenCalled();
  });

  it('does not write a memory after cancellation while embedding', async () => {
    const ctrl = new AbortController();
    let release!: (value: number[]) => void;
    const embed = { embed: vi.fn(() => new Promise<number[]>((resolve) => { release = resolve; })) };
    const prisma = { userMemory: { upsert: vi.fn() } };
    const tool = new MemorySaveTool(prisma as any, embed as any);
    const pending = tool.execute({ key: 'brand', value: 'Own Brand' }, { ...ctx, signal: ctrl.signal });
    const rejected = expect(pending).rejects.toThrow('embedding canceled');
    await vi.waitFor(() => expect(embed.embed).toHaveBeenCalledOnce());
    ctrl.abort(new Error('embedding canceled'));
    release([1, 0]);
    await rejected;
    expect(prisma.userMemory.upsert).not.toHaveBeenCalled();
  });

  it('checks the owning execution lease again after embedding and before upsert', async () => {
    const prisma = { userMemory: { upsert: vi.fn() } };
    const embed = { embed: vi.fn().mockResolvedValue([1, 0]) };
    const assertRunActive = vi.fn().mockRejectedValue(new Error('lease superseded'));
    const tool = new MemorySaveTool(prisma as any, embed as any);
    await expect(tool.execute({ key: 'brand', value: 'Own Brand' }, { ...ctx, assertRunActive })).rejects.toThrow('lease superseded');
    expect(assertRunActive).toHaveBeenCalledOnce();
    expect(prisma.userMemory.upsert).not.toHaveBeenCalled();
  });
});
