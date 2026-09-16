import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OpportunityFinderService } from './opportunity-finder.service';

/**
 * Pure-unit smoke. Prisma + LLM are mocked.
 * Covers: createScan validation, listScans/getScan tenant scoping,
 * promoteToWatchlist dedup + tenant scoping, generateBrief 404.
 */

function makeService(opts: { prisma?: any; structured?: any } = {}) {
  const prisma = opts.prisma ?? {
    opportunityScan: {
      create: vi.fn(async ({ data }: any) => ({ id: 'scan-1', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    opportunityNiche: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      deleteMany: vi.fn(),
      create: vi.fn(async ({ data }: any) => ({ id: 'n-1', ...data })),
    },
    asinSnapshot: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    opportunityBrief: {
      create: vi.fn(async ({ data }: any) => ({ id: 'br-1', ...data })),
    },
    watchlistItem: {
      findMany: vi.fn().mockResolvedValue([]),
      createMany: vi.fn(async ({ data }: any) => ({ count: data.length })),
    },
    $transaction: vi.fn(async (ops: any[]) => Promise.all(ops)),
  };
  const structured = opts.structured ?? {
    complete: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new OpportunityFinderService(prisma as any, structured as any);
}

describe('OpportunityFinderService — createScan validation', () => {
  it('rejects when both seedQuery and category are missing', async () => {
    const svc = makeService();
    await expect(
      svc.createScan('t1', 'u1', { marketplace: 'US' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('persists tenantId from caller, swallows background runScan failures', async () => {
    const create = vi.fn(async ({ data }: any) => ({ id: 'scan-1', ...data }));
    const svc = makeService({
      prisma: {
        opportunityScan: {
          create,
          findUnique: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        $transaction: vi.fn(),
      },
    });
    const r = await svc.createScan('tenant-7', 'user-1', {
      seedQuery: 'yoga mat',
      marketplace: 'US',
    } as any);
    expect(create.mock.calls[0][0].data.tenantId).toBe('tenant-7');
    expect(create.mock.calls[0][0].data.userId).toBe('user-1');
    expect(r.id).toBe('scan-1');
    // 让 fire-and-forget 的 runScan 走完（即便失败也不能抛）
    await new Promise((res) => setTimeout(res, 5));
  });
});

describe('OpportunityFinderService — tenant scoping on reads', () => {
  it('listScans uses tenantId in where, returns nextCursor null when under limit', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 's1', tenantId: 't1' }]);
    const svc = makeService({
      prisma: {
        opportunityScan: { findMany },
        opportunityNiche: { findMany: vi.fn().mockResolvedValue([]) },
      },
    });
    const r = await svc.listScans('t1', 30);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 't1' });
    expect(r.nextCursor).toBeNull();
  });

  it('getScan with cross-tenant id returns NotFound', async () => {
    const svc = makeService({
      prisma: {
        opportunityScan: { findFirst: vi.fn().mockResolvedValue(null) },
        opportunityNiche: { findMany: vi.fn() },
        asinSnapshot: { count: vi.fn() },
      },
    });
    await expect(svc.getScan('tenant-A', 'scan-from-B')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getScan loads niches scoped to same tenantId', async () => {
    const scan = { id: 's1', tenantId: 't1' };
    const findFirst = vi.fn().mockResolvedValue(scan);
    const nicheFind = vi.fn().mockResolvedValue([]);
    const snapCount = vi.fn().mockResolvedValue(0);
    const svc = makeService({
      prisma: {
        opportunityScan: { findFirst },
        opportunityNiche: { findMany: nicheFind },
        asinSnapshot: { count: snapCount },
      },
    });
    await svc.getScan('t1', 's1');
    expect(nicheFind.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', scanId: 's1' });
    expect(snapCount.mock.calls[0][0].where).toMatchObject({ tenantId: 't1', scanId: 's1' });
  });
});

describe('OpportunityFinderService — generateBrief', () => {
  it('throws NotFound when niche missing for tenant', async () => {
    const svc = makeService({
      prisma: { opportunityNiche: { findFirst: vi.fn().mockResolvedValue(null) } },
    });
    await expect(
      svc.generateBrief('t1', 'no-niche', { extraConstraints: 'x' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OpportunityFinderService — promoteToWatchlist', () => {
  it('dedups against existing watchlist asins for same (tenant,user)', async () => {
    const niche = {
      id: 'n1',
      tenantId: 't1',
      label: 'wireless earbuds',
      asinIds: ['B0AAA', 'B0BBB', 'B0CCC'],
    };
    const findMany = vi.fn().mockResolvedValue([{ asin: 'B0AAA' }]); // already watched
    const createMany = vi.fn(async ({ data }: any) => ({ count: data.length }));
    const svc = makeService({
      prisma: {
        opportunityNiche: { findFirst: vi.fn().mockResolvedValue(niche) },
        watchlistItem: { findMany, createMany },
      },
    });
    const r = await svc.promoteToWatchlist('t1', 'u1', 'n1', { topN: 10 } as any);
    expect(r.itemsCreated).toBe(2);
    // confirm dedupe query is tenant+user scoped
    expect(findMany.mock.calls[0][0].where.tenantId).toBe('t1');
    expect(findMany.mock.calls[0][0].where.userId).toBe('u1');
    // confirm created rows are tenant-tagged
    for (const row of createMany.mock.calls[0][0].data) {
      expect(row.tenantId).toBe('t1');
      expect(row.userId).toBe('u1');
    }
  });

  it('returns 0 if niche belongs to a different tenant', async () => {
    const svc = makeService({
      prisma: { opportunityNiche: { findFirst: vi.fn().mockResolvedValue(null) } },
    });
    await expect(
      svc.promoteToWatchlist('attacker', 'u1', 'someone-elses-niche', {} as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
