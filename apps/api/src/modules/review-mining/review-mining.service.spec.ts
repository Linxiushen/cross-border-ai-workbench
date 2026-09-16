import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ReviewMiningService } from './review-mining.service';

/**
 * Pure-unit smoke. All Prisma + LLM dependencies are mocked.
 * Covers: ingest input validation, listReviews tenant scoping,
 * getLatestReport not-found path, linkToListingDraft pain-point flow.
 */

function makeService(opts: { prisma?: any; structured?: any } = {}) {
  const prisma = opts.prisma ?? {
    review: {
      createMany: vi.fn(async ({ data }: any) => ({ count: data.length })),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      count: vi.fn().mockResolvedValue(0),
    },
    reviewTheme: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(async ({ data }: any) => ({ id: 'th-1', ...data })),
    },
    reviewThemeReport: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }: any) => ({ id: 'rep-1', ...data, generatedAt: new Date() })),
    },
  };
  const structured = opts.structured ?? {
    complete: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new ReviewMiningService(prisma as any, structured as any);
}

describe('ReviewMiningService — ASIN validation', () => {
  it('ingestReviews rejects short asin', async () => {
    const svc = makeService();
    await expect(svc.ingestReviews('t1', 'ab', 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ingestReviews rejects empty asin', async () => {
    const svc = makeService();
    await expect(svc.ingestReviews('t1', '', 'US')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ingestReviews rejects asin > 20 chars', async () => {
    const svc = makeService();
    await expect(svc.ingestReviews('t1', 'X'.repeat(25), 'US')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ReviewMiningService — ingestReviews honest default', () => {
  it('does NOT fabricate stub reviews by default (real source, no demo flag)', async () => {
    const createMany = vi.fn();
    const deleteMany = vi.fn(async (_args: any) => ({ count: 0 }));
    const svc = makeService({ prisma: { review: { createMany, deleteMany } } });
    const r = await svc.ingestReviews('tenant-A', 'B0TEST1234', 'US', 'sp_api');
    expect(r.queued).toBe(0);
    expect(createMany).not.toHaveBeenCalled();
    // a real ingest purges any leftover demo stubs so provenance can't stick at "mixed"
    expect(deleteMany).toHaveBeenCalled();
    expect(deleteMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 'tenant-A',
      asin: 'B0TEST1234',
      reviewerId: { startsWith: 'stub-' },
    });
  });
});

describe('ReviewMiningService — ingestReviews demo seeding (explicit opt-in)', () => {
  it('every stub row carries the tenantId from arg, never crosses tenants', async () => {
    const createMany = vi.fn(async ({ data }: any) => ({ count: data.length }));
    const svc = makeService({ prisma: { review: { createMany } } });
    const r = await svc.ingestReviews('tenant-A', 'B0TEST1234', 'US', 'sp_api', { seedDemo: true });
    expect(r.queued).toBeGreaterThan(0);
    const rows = createMany.mock.calls[0][0].data as any[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.tenantId).toBe('tenant-A');
      expect(row.asin).toBe('B0TEST1234');
      expect(row.marketplace).toBe('US');
      // stub rows must be tagged so provenance detection can spot synthetic data
      expect(String(row.reviewerId)).toMatch(/^stub-/);
    }
  });

  it('different tenants produce independent row sets', async () => {
    const calls: any[] = [];
    const createMany = vi.fn(async ({ data }: any) => {
      calls.push(data);
      return { count: data.length };
    });
    const svc = makeService({ prisma: { review: { createMany } } });
    await svc.ingestReviews('tenant-A', 'B0AAA00000', 'US', 'sp_api', { seedDemo: true });
    await svc.ingestReviews('tenant-B', 'B0BBB00000', 'US', 'sp_api', { seedDemo: true });
    expect(calls[0][0].tenantId).toBe('tenant-A');
    expect(calls[1][0].tenantId).toBe('tenant-B');
  });
});

describe('ReviewMiningService — listReviews tenant scoping', () => {
  it('passes tenantId in where clause for both findMany and count', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const svc = makeService({
      prisma: {
        review: { findMany, count },
        reviewTheme: { findMany: vi.fn().mockResolvedValue([]) },
      },
    });
    await svc.listReviews('tenant-XYZ', { asin: 'B0ABCDE123', page: 2, pageSize: 10 });
    expect(findMany.mock.calls[0][0].where.tenantId).toBe('tenant-XYZ');
    expect(count.mock.calls[0][0].where.tenantId).toBe('tenant-XYZ');
    expect(findMany.mock.calls[0][0].skip).toBe(10);
    expect(findMany.mock.calls[0][0].take).toBe(10);
  });

  it('filter by sentiment narrows where', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const svc = makeService({
      prisma: {
        review: { findMany, count: vi.fn().mockResolvedValue(0) },
      },
    });
    await svc.listReviews('t', { asin: 'B0FFFF1234', sentiment: 'negative' });
    expect(findMany.mock.calls[0][0].where.sentiment).toBe('negative');
  });
});

describe('ReviewMiningService — getLatestReport', () => {
  it('throws NotFoundException when no report for asin', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const svc = makeService({
      prisma: { reviewThemeReport: { findFirst } },
    });
    await expect(svc.getLatestReport('t1', 'B0NONE12345')).rejects.toBeInstanceOf(NotFoundException);
    expect(findFirst.mock.calls[0][0].where).toEqual({ tenantId: 't1', asin: 'B0NONE12345' });
  });
});

describe('ReviewMiningService — linkToListingDraft', () => {
  it('returns 404 if report belongs to a different tenant (find returns null)', async () => {
    const svc = makeService({
      prisma: {
        reviewThemeReport: { findFirst: vi.fn().mockResolvedValue(null) },
        reviewTheme: { findMany: vi.fn().mockResolvedValue([]) },
      },
    });
    await expect(svc.linkToListingDraft('attacker-tenant', 'report-from-other', 'draft-x')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('only emits painPoint themes when present', async () => {
    const report = { id: 'rep-1', tenantId: 't1', themeIds: ['th1', 'th2'] };
    const themes = [
      { id: 'th1', label: 'flimsy strap', summary: 'breaks easily', kind: 'painPoint' },
      { id: 'th2', label: 'great value', summary: 'good deal', kind: 'praise' },
    ];
    // prismaAny.listingDraftSuggestion?.create — leave undefined so we hit the fallback branch
    const svc = makeService({
      prisma: {
        reviewThemeReport: { findFirst: vi.fn().mockResolvedValue(report) },
        reviewTheme: { findMany: vi.fn().mockResolvedValue([themes[0]]) }, // service filters by kind='painPoint'
      },
    });
    const out = await svc.linkToListingDraft('t1', 'rep-1', 'draft-1');
    expect(out.painPoints).toHaveLength(1);
    expect(out.painPoints[0].label).toBe('flimsy strap');
  });
});
