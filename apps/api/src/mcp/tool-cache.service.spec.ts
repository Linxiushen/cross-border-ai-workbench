import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { ToolCacheService } from './tool-cache.service';
import { MCPTool, MCPToolResult } from './mcp.types';

const tool = { definition: { name: 'test_lookup', cache: { ttlSeconds: 60 } } } as MCPTool;
const originalFreshness = '2026-01-01T00:00:00.000Z';
const real = (): MCPToolResult => ({ output: { count: 42 }, provenance: { source: 'real', freshness: originalFreshness, confidence: 0.7, note: 'Provider export' }, creditsCharged: 3 });

describe('Tool cache trust and lifecycle', () => {
  let rows: Map<string, any>;
  let prisma: any;
  let service: ToolCacheService;
  const key = (where: any) => JSON.stringify(where.tenantId_toolName_inputHash);
  beforeEach(() => {
    rows = new Map();
    prisma = { toolCache: {
      findUnique: vi.fn(async ({ where }) => rows.get(key(where)) ?? null),
      update: vi.fn().mockResolvedValue({}),
      upsert: vi.fn(async ({ where, create, update }) => {
        const prior = rows.get(key(where));
        rows.set(key(where), prior ? { ...prior, ...update } : { id: 'cache-id', createdAt: new Date('2020-01-01'), ...create });
      }),
    } };
    service = new ToolCacheService(prisma);
  });

  it('roundtrips original data and provenance without treating cache write time as acquisition time', async () => {
    const execute = vi.fn(async () => real());
    await service.runWithCache(tool, 'tenant-a', { query: 'one' }, execute);
    const hit = await service.runWithCache(tool, 'tenant-a', { query: 'one' }, execute);
    expect(execute).toHaveBeenCalledOnce();
    expect(hit).toMatchObject({ output: { count: 42 }, creditsCharged: 0, _cacheHit: true,
      provenance: { source: 'cached_real', freshness: originalFreshness, confidence: 0.7 } });
    expect(hit.provenance?.note).toContain('Provider export');
  });

  it('does not invent freshness when a source declares real data but no acquisition timestamp', async () => {
    const execute = vi.fn(async () => ({ output: { count: 42 }, provenance: { source: 'real' as const } }));
    await service.runWithCache(tool, 'tenant-a', {}, execute);
    const hit = await service.runWithCache(tool, 'tenant-a', {}, execute);
    expect(hit.provenance?.source).toBe('cached_real');
    expect(hit.provenance?.freshness).toBeUndefined();
  });

  it.each([
    { output: { count: 42 } },
    { output: { error: 'provider unavailable' }, provenance: { source: 'real' } },
    { output: { count: 42 }, provenance: { source: 'estimated' } },
    { output: { count: 42 }, provenance: { source: 'synthetic' } },
    { output: { count: 42 }, provenance: { source: 'seeded_demo' } },
    { output: { count: 42 }, provenance: { source: 'mixed' } },
  ])('does not persist unknown, unsuccessful, or non-real results: %j', async (result) => {
    await service.runWithCache(tool, 'tenant-a', {}, async () => result as MCPToolResult);
    expect(prisma.toolCache.upsert).not.toHaveBeenCalled();
  });

  it('rejects pre-versioned rows rather than silently upgrading unverified legacy cache data', async () => {
    prisma.toolCache.findUnique.mockResolvedValue({ id: 'old', output: { count: 99 }, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() });
    const execute = vi.fn(async () => real());
    const result = await service.runWithCache(tool, 'tenant-a', {}, execute);
    expect(result.output).toEqual({ count: 42 });
    expect(execute).toHaveBeenCalledOnce();
    const inputHash = prisma.toolCache.findUnique.mock.calls[0][0].where.tenantId_toolName_inputHash.inputHash;
    expect(inputHash).not.toBe(createHash('sha256').update('{}').digest('hex'));
  });

  it('keeps cache envelope metadata distinct from identically named output fields', async () => {
    const output = { _linkfoxToolCache: 1, output: { value: 12 }, provenance: { source: 'synthetic' }, storedAt: 'user data' };
    const execute = vi.fn(async () => ({ ...real(), output }));
    await service.runWithCache(tool, 'tenant-a', {}, execute);
    expect((await service.runWithCache(tool, 'tenant-a', {}, execute)).output).toEqual(output);
    expect(execute).toHaveBeenCalledOnce();
  });

  it('shares only canonically equal input in the same tenant', async () => {
    const execute = vi.fn(async () => real());
    await service.runWithCache(tool, 'tenant-a', { z: 1, a: 2 }, execute);
    await service.runWithCache(tool, 'tenant-a', { a: 2, z: 1 }, execute);
    await service.runWithCache(tool, 'tenant-b', { a: 2, z: 1 }, execute);
    await service.runWithCache(tool, 'tenant-a', { a: 2, z: 2 }, execute);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('never caches an approval-required operation even if a tool accidentally opts in', async () => {
    const sensitive = { definition: { ...tool.definition, requiresApproval: true } } as MCPTool;
    const execute = vi.fn(async () => real());
    await service.runWithCache(sensitive, 'tenant-a', {}, execute);
    await service.runWithCache(sensitive, 'tenant-a', {}, execute);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(prisma.toolCache.findUnique).not.toHaveBeenCalled();
    expect(prisma.toolCache.upsert).not.toHaveBeenCalled();
  });
});
