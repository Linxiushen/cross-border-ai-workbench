import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ListingStudioService } from './listing-studio.service';

/**
 * Pure-unit smoke. Prisma + LLM are mocked.
 * Covers: createDraft tenant tagging, getDraft cross-tenant guard,
 * computeKeywordCoverage deterministic logic + tenant guard,
 * generateCopy guard rails (missing features / not found).
 */

function makeService(opts: { prisma?: any; structured?: any } = {}) {
  const prisma = opts.prisma ?? {
    listingDraft: {
      create: vi.fn(async ({ data }: any) => ({ id: 'draft-1', ...data, createdAt: new Date() })),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    listingVersion: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }: any) => ({ id: 'v-1', ...data })),
      update: vi.fn(),
    },
    listing: {
      create: vi.fn(async ({ data }: any) => ({ id: 'l-1', ...data })),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    listingAuditReport: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }: any) => ({ id: 'ar-1', ...data })),
    },
  };
  const structured = opts.structured ?? {
    complete: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new ListingStudioService(prisma as any, structured as any, { get: () => undefined } as any);
}

describe('ListingStudioService — createDraft', () => {
  it('persists tenantId + userId from caller, never trusts body', async () => {
    const create = vi.fn(async ({ data }: any) => ({ id: 'd-1', ...data, createdAt: new Date() }));
    const svc = makeService({ prisma: { listingDraft: { create } } });
    await svc.createDraft('tenant-Z', 'user-7', {
      marketplace: 'US' as any,
      seedKeywords: ['yoga mat', 'thick mat'],
      productFeatures: ['non-slip', 'eco PU'],
      brand: 'Acme',
    } as any);
    const payload = create.mock.calls[0][0].data;
    expect(payload.tenantId).toBe('tenant-Z');
    expect(payload.userId).toBe('user-7');
    expect(payload.status).toBe('draft');
    expect(payload.brand).toBe('Acme');
  });
});

describe('ListingStudioService — getDraft cross-tenant guard', () => {
  it('throws NotFound when draft id does not exist', async () => {
    const svc = makeService({
      prisma: { listingDraft: { findUnique: vi.fn().mockResolvedValue(null) } },
    });
    await expect(svc.getDraft('t1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws Forbidden when draft belongs to a different tenant', async () => {
    const svc = makeService({
      prisma: {
        listingDraft: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 'tenant-OWNER', listingId: null }),
        },
      },
    });
    await expect(svc.getDraft('attacker-tenant', 'd1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns draft + null latestVersion when no listingId', async () => {
    const draft = { id: 'd1', tenantId: 't1', listingId: null };
    const svc = makeService({
      prisma: { listingDraft: { findUnique: vi.fn().mockResolvedValue(draft) } },
    });
    const r = await svc.getDraft('t1', 'd1');
    expect(r.draft).toBe(draft);
    expect(r.latestVersion).toBeNull();
    expect(r.latestAudit).toBeNull();
  });
});

describe('ListingStudioService — generateCopy preconditions', () => {
  it('throws NotFound when draft missing', async () => {
    const svc = makeService({
      prisma: { listingDraft: { findUnique: vi.fn().mockResolvedValue(null) } },
    });
    await expect(svc.generateCopy('t1', 'u1', 'd-missing', {} as any)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws Forbidden when draft tenant mismatches', async () => {
    const svc = makeService({
      prisma: {
        listingDraft: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 'other', productFeatures: ['x'] }),
        },
      },
    });
    await expect(svc.generateCopy('me', 'u1', 'd1', {} as any)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws BadRequest when draft has no productFeatures', async () => {
    const svc = makeService({
      prisma: {
        listingDraft: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'd1',
            tenantId: 't1',
            seedKeywords: ['kw'],
            productFeatures: [],
            marketplace: 'US',
          }),
        },
      },
    });
    await expect(svc.generateCopy('t1', 'u1', 'd1', {} as any)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ListingStudioService — computeKeywordCoverage', () => {
  function makeWithVersion(version: any) {
    return makeService({
      prisma: {
        listingVersion: { findUnique: vi.fn().mockResolvedValue(version) },
      },
    });
  }

  it('marks all keywords covered when present in title/bullets/description/searchTerms', async () => {
    const version = {
      id: 'v1',
      title: 'Premium Yoga Mat',
      bullets: ['non slip surface', 'durable construction'],
      description: 'a great mat',
      searchTerms: 'mat yoga premium',
      listing: { tenantId: 't1' },
    };
    const svc = makeWithVersion(version);
    const r = await svc.computeKeywordCoverage('t1', 'v1', ['yoga', 'NON SLIP', 'mat']);
    expect(r.covered.sort()).toEqual(['NON SLIP', 'mat', 'yoga'].sort());
    expect(r.missing).toEqual([]);
  });

  it('reports missing keywords case-insensitively', async () => {
    const version = {
      id: 'v1',
      title: 'Premium Yoga Mat',
      bullets: ['non slip surface'],
      description: '',
      searchTerms: '',
      listing: { tenantId: 't1' },
    };
    const svc = makeWithVersion(version);
    const r = await svc.computeKeywordCoverage('t1', 'v1', ['yoga', 'bluetooth']);
    expect(r.covered).toEqual(['yoga']);
    expect(r.missing).toEqual(['bluetooth']);
  });

  it('rejects cross-tenant version lookup', async () => {
    const version = {
      id: 'v1',
      title: '...',
      bullets: [],
      description: '',
      searchTerms: '',
      listing: { tenantId: 'real-owner' },
    };
    const svc = makeWithVersion(version);
    await expect(
      svc.computeKeywordCoverage('attacker', 'v1', ['x']),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws NotFound when version id unknown', async () => {
    const svc = makeWithVersion(null);
    await expect(svc.computeKeywordCoverage('t1', 'missing', [])).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ListingStudioService — local finalization is distinct from store publishing', () => {
  function finalizationFixture() {
    const version = { id: 'v1', listingId: 'l1', versionNo: 1, title: 'Reviewed title', bullets: ['1', '2', '3', '4', '5'], description: 'Description', searchTerms: 'search', attributes: { rationale: 'original', publishedAt: 'legacy-fake-date' }, images: [], brand: 'Acme' };
    const tx = {
      listingDraft: { findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 't1', listingId: 'l1' }), update: vi.fn() },
      listing: { findUnique: vi.fn().mockResolvedValue({ id: 'l1', tenantId: 't1', status: 'draft' }), update: vi.fn() },
      listingVersion: { findFirst: vi.fn().mockResolvedValue(version), update: vi.fn(), create: vi.fn(async ({ data }) => ({ id: 'v2', ...data })) },
      listingAuditReport: { findFirst: vi.fn().mockResolvedValue({ id: 'audit1', listingVersionId: 'v1', tenantId: 't1' }) },
    };
    const prisma = { ...tx, $transaction: vi.fn((callback) => callback(tx)) };
    return { svc: makeService({ prisma }), tx, version, prisma };
  }

  it('records reviewed version metadata without marking any Listing live or Draft published', async () => {
    const { svc, tx } = finalizationFixture();
    const result = await svc.finalizeDraft('t1', 'u1', 'd1', { expectedVersionId: 'v1' });
    expect(result).toMatchObject({ finalized: true, externallyPublished: false, listingVersionId: 'v1', auditReportId: 'audit1' });
    expect(tx.listingVersion.update).toHaveBeenCalledWith({ where: { id: 'v1' }, data: { attributes: expect.objectContaining({ rationale: 'original', finalizedBy: 'u1', auditReportId: 'audit1', externallyPublished: false }) } });
    expect(tx.listingVersion.update.mock.calls[0][0].data.attributes).not.toHaveProperty('publishedAt');
    expect(tx.listing.update).not.toHaveBeenCalled();
    expect(tx.listingDraft.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { status: 'audited' } });
  });

  it('requires a matching saved version and an audit of that version', async () => {
    const { svc, tx } = finalizationFixture();
    await expect(svc.finalizeDraft('t1', 'u1', 'd1', { expectedVersionId: 'stale' })).rejects.toThrow('版本已更新');
    tx.listingAuditReport.findFirst.mockResolvedValue(null);
    await expect(svc.finalizeDraft('t1', 'u1', 'd1', { expectedVersionId: 'v1' })).rejects.toThrow('先审计');
    expect(tx.listingVersion.update).not.toHaveBeenCalled();
  });

  it('rejects cross-tenant draft ownership and a draft pointing to another tenant listing', async () => {
    const { svc, tx } = finalizationFixture();
    await expect(svc.finalizeDraft('other', 'u1', 'd1', { expectedVersionId: 'v1' })).rejects.toBeInstanceOf(ForbiddenException);
    tx.listing.findUnique.mockResolvedValue({ id: 'l1', tenantId: 'other', status: 'draft' });
    await expect(svc.finalizeDraft('t1', 'u1', 'd1', { expectedVersionId: 'v1' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.listingVersion.update).not.toHaveBeenCalled();
  });

  it('legacy /publish rejects explicitly and cannot report a false successful publication', async () => {
    const { svc, tx } = finalizationFixture();
    await expect(svc.publishDraft('t1', 'u1', 'd1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.publishDraft('other', 'u1', 'd1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.listing.update).not.toHaveBeenCalled();
    expect(tx.listingDraft.update).not.toHaveBeenCalled();
  });

  it('saves edits as a new version without inheriting audit/finalization metadata', async () => {
    const { svc, tx } = finalizationFixture();
    const saved = await svc.saveDraftVersion('t1', 'u1', 'd1', { expectedVersionId: 'v1', title: 'Edited', bullets: ['1', '2', '3', '4', '5'], description: 'Edited description', searchTerms: 'new search' });
    expect(saved).toMatchObject({ id: 'v2', versionNo: 2, generatedBy: 'manual', title: 'Edited' });
    expect(saved.attributes).not.toHaveProperty('finalizedAt');
    expect(tx.listingDraft.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { status: 'generated' } });
    expect(tx.listing.update).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { currentVersionId: 'v2' } });
  });

  it('enforces backend search-term UTF-8 byte limits before creating a version', async () => {
    const { svc, prisma } = finalizationFixture();
    await expect(svc.saveDraftVersion('t1', 'u1', 'd1', { expectedVersionId: 'v1', title: 'title', bullets: ['1', '2', '3', '4', '5'], description: 'description', searchTerms: '中'.repeat(100) })).rejects.toThrow('250 UTF-8 bytes');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
