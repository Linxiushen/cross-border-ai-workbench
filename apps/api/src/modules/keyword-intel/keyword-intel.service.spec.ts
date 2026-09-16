import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { KeywordIntelService } from './keyword-intel.service';

/**
 * Pure-unit smoke. All Prisma + LLM dependencies are mocked.
 * Covers: input validation, tenant scoping of queries, snapshotRanks loop.
 * No env vars, no live LLM.
 */

function makeService(opts: {
  prisma?: any;
  structured?: any;
  embeddings?: any;
} = {}) {
  const prisma = opts.prisma ?? {
    keywordTerm: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(async ({ data }: any) => ({ id: 'term-1', ...data })),
      upsert: vi.fn(async ({ create }: any) => ({ id: 'term-1', ...create })),
    },
    keywordCluster: {
      create: vi.fn(async ({ data }: any) => ({ id: 'cl-1', ...data })),
      update: vi.fn(async ({ data }: any) => ({ id: 'cl-1', ...data })),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    keywordTracker: {
      create: vi.fn(async ({ data }: any) => ({ id: 'tr-1', ...data })),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    keywordRankSnapshot: {
      create: vi.fn(async ({ data }: any) => ({ id: 'snap-1', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
    },
    scheduledJob: {
      create: vi.fn(async ({ data }: any) => ({ id: 'job-1', ...data })),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  const structured = opts.structured ?? {
    completeZod: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new KeywordIntelService(prisma as any, structured as any, opts.embeddings);
}

describe('KeywordIntelService — input validation', () => {
  it('reverseAsin rejects empty asins', async () => {
    const svc = makeService();
    await expect(svc.reverseAsin('t1', [], 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reverseAsin rejects >20 asins', async () => {
    const svc = makeService();
    const asins = Array.from({ length: 21 }, (_, i) => `B0000000${i.toString().padStart(2, '0')}`);
    await expect(svc.reverseAsin('t1', asins, 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('expandSeed rejects empty seeds', async () => {
    const svc = makeService();
    await expect(svc.expandSeed('t1', [], 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('trackKeywords rejects empty asin', async () => {
    const svc = makeService();
    await expect(svc.trackKeywords('t1', '', ['kw'], 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('trackKeywords rejects empty keywords', async () => {
    const svc = makeService();
    await expect(svc.trackKeywords('t1', 'B0XYZ12345', [], 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('asserts missing tenantId', async () => {
    const svc = makeService();
    await expect(svc.expandSeed('', ['kw'], 'US')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('KeywordIntelService — tenant scoping', () => {
  it('listTerms filters by tenantId in where clause', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const svc = makeService({
      prisma: {
        keywordTerm: { findMany },
      },
    });
    await svc.listTerms('tenant-X', { q: 'foo', limit: 10 });
    const callArg = findMany.mock.calls[0][0];
    expect(callArg.where.tenantId).toBe('tenant-X');
    expect(callArg.where.term).toEqual({ contains: 'foo', mode: 'insensitive' });
  });

  it('getTrackerByAsin filters tracker AND snapshots AND terms by tenantId', async () => {
    const tracker = { id: 'tr-77', tenantId: 'tenant-Y', asin: 'B0XYZ', keywordTermIds: ['k1', 'k2'] };
    const findFirst = vi.fn().mockResolvedValue(tracker);
    const snapFind = vi.fn().mockResolvedValue([]);
    const termFind = vi.fn().mockResolvedValue([]);
    const svc = makeService({
      prisma: {
        keywordTracker: { findFirst },
        keywordRankSnapshot: { findMany: snapFind },
        keywordTerm: { findMany: termFind },
      },
    });
    await svc.getTrackerByAsin('tenant-Y', 'b0xyz');
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-Y', asin: 'B0XYZ' });
    expect(snapFind.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-Y', trackerId: 'tr-77' });
    expect(termFind.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-Y' });
  });

  it('narrateCluster only matches cluster of same tenant (cross-tenant returns 404)', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const svc = makeService({
      prisma: {
        keywordCluster: { findFirst, update: vi.fn() },
        keywordTerm: { findMany: vi.fn().mockResolvedValue([]) },
      },
    });
    await expect(svc.narrateCluster('tenant-A', 'cluster-from-tenant-B')).rejects.toBeInstanceOf(NotFoundException);
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'cluster-from-tenant-B', tenantId: 'tenant-A' });
  });
});

describe('KeywordIntelService — snapshotRanks', () => {
  it('throws when tracker missing', async () => {
    const svc = makeService({
      prisma: {
        keywordTracker: { findUnique: vi.fn().mockResolvedValue(null) },
      },
    });
    await expect(svc.snapshotRanks('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('writes one simulated snapshot per termId when simulate=true', async () => {
    const tracker = { id: 'tr-9', tenantId: 'tenant-Z', keywordTermIds: ['a', 'b', 'c'] };
    const create = vi.fn(async ({ data }: any) => ({ id: 'snap', ...data }));
    const svc = makeService({
      prisma: {
        keywordTracker: { findUnique: vi.fn().mockResolvedValue(tracker) },
        keywordRankSnapshot: { create },
      },
    });
    const snaps = await svc.snapshotRanks('tr-9', { simulate: true });
    expect(snaps).toHaveLength(3);
    for (const call of create.mock.calls) {
      expect(call[0].data.tenantId).toBe('tenant-Z');
      expect(call[0].data.trackerId).toBe('tr-9');
      expect(call[0].data.rank).toBeGreaterThanOrEqual(1);
    }
  });

  it('honest default: fabricates NOTHING without simulate (no real SERP source)', async () => {
    const tracker = { id: 'tr-9', tenantId: 'tenant-Z', keywordTermIds: ['a', 'b', 'c'] };
    const create = vi.fn();
    const svc = makeService({
      prisma: {
        keywordTracker: { findUnique: vi.fn().mockResolvedValue(tracker) },
        keywordRankSnapshot: { create },
      },
    });
    const snaps = await svc.snapshotRanks('tr-9');
    expect(snaps).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });
});
