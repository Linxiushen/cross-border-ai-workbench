import { describe, it, expect, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProfitPulseService } from './profit-pulse.service';

/**
 * Pure-unit smoke. Prisma + LLM are mocked.
 * Covers: upsertCostProfile validation + tenant tagging,
 * runRollup no-op when zero accounts, listSnapshots/listAnomalies tenant scope,
 * explainAnomaly cross-tenant guard.
 */

function makeService(opts: { prisma?: any; structured?: any } = {}) {
  const prisma = opts.prisma ?? {
    skuCostProfile: {
      upsert: vi.fn(async ({ create }: any) => ({ id: 'cp-1', ...create })),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    amazonAccount: { findMany: vi.fn().mockResolvedValue([]) },
    amazonOrderItem: { findMany: vi.fn().mockResolvedValue([]) },
    amazonAdCampaign: { findMany: vi.fn().mockResolvedValue([]) },
    skuProfitSnapshot: {
      upsert: vi.fn(async ({ create }: any) => ({ id: 'snap-1', ...create })),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
    },
    profitAnomaly: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }: any) => ({ id: 'an-1', ...data })),
      update: vi.fn(),
    },
  };
  const structured = opts.structured ?? {
    complete: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new ProfitPulseService(prisma as any, structured as any, { get: () => undefined } as any);
}

describe('ProfitPulseService — upsertCostProfile', () => {
  it('rejects missing sku', async () => {
    const svc = makeService();
    await expect(
      svc.upsertCostProfile('t1', { sku: '', unitCogsCents: 100 } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('passes tenantId into upsert "where" composite + create payload', async () => {
    const upsert = vi.fn(async ({ create }: any) => ({ id: 'cp-1', ...create }));
    const svc = makeService({ prisma: { skuCostProfile: { upsert } } });
    await svc.upsertCostProfile('tenant-Z', {
      sku: 'SKU-1',
      unitCogsCents: 350,
      effectiveFrom: '2025-01-01T00:00:00.000Z',
    } as any);
    const call = upsert.mock.calls[0][0];
    expect(call.where.tenantId_sku_effectiveFrom.tenantId).toBe('tenant-Z');
    expect(call.create.tenantId).toBe('tenant-Z');
    expect(call.create.sku).toBe('SKU-1');
    expect(call.create.unitCogsCents).toBe(350);
  });
});

describe('ProfitPulseService — runRollup', () => {
  it('is a no-op when tenant has zero amazon accounts', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const itemsFind = vi.fn();
    const svc = makeService({
      prisma: {
        amazonAccount: { findMany },
        amazonOrderItem: { findMany: itemsFind },
      },
    });
    const r = await svc.runRollup('tenant-noamz', 'd' as any);
    expect(findMany.mock.calls[0][0].where.tenantId).toBe('tenant-noamz');
    expect(r.snapshotsWritten).toBe(0);
    expect(r.anomaliesFound).toBe(0);
    expect(itemsFind).not.toHaveBeenCalled();
  });

  it('returns zero when accounts exist but no order items in window', async () => {
    const svc = makeService({
      prisma: {
        amazonAccount: { findMany: vi.fn().mockResolvedValue([{ id: 'acc-1' }]) },
        amazonOrderItem: { findMany: vi.fn().mockResolvedValue([]) },
      },
    });
    const r = await svc.runRollup('t1', 'd' as any);
    expect(r.snapshotsWritten).toBe(0);
  });
});

describe('ProfitPulseService — listSnapshots', () => {
  it('scopes where by tenantId+period and returns empty when no period', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const svc = makeService({
      prisma: { skuProfitSnapshot: { findFirst, findMany: vi.fn(), count: vi.fn() } },
    });
    const r = await svc.listSnapshots('tenant-A', { period: 'w' } as any);
    expect(findFirst.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-A', period: 'w' });
    expect(r.rows).toEqual([]);
    expect(r.periodStart).toBeNull();
  });

  it('caps pageSize at 200 + applies tenantId scope', async () => {
    const periodStart = new Date('2025-01-01');
    const findFirst = vi.fn().mockResolvedValue({ periodStart });
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const svc = makeService({
      prisma: { skuProfitSnapshot: { findFirst, findMany, count } },
    });
    await svc.listSnapshots('t1', { period: 'd', pageSize: 99999 } as any);
    expect(findMany.mock.calls[0][0].take).toBe(200);
    expect(findMany.mock.calls[0][0].where).toEqual({ tenantId: 't1', period: 'd', periodStart });
  });
});

describe('ProfitPulseService — listAnomalies tenant scoping', () => {
  it('always passes tenantId in where, optionally filters severity', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const svc = makeService({
      prisma: { profitAnomaly: { findMany } },
    });
    await svc.listAnomalies('tenant-XYZ', { severity: 'high' } as any);
    expect(findMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-XYZ', severity: 'high' });
  });
});

describe('ProfitPulseService — explainAnomaly cross-tenant guard', () => {
  it('throws NotFound when anomaly tenantId mismatches caller', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'an1',
      tenantId: 'tenant-OWNER',
      snapshot: { period: 'd', periodStart: new Date(), revenueCents: 0, marginPct: 0, adSpendCents: 0, amazonFeesCents: 0, refundsCents: 0, unitsSold: 0, acosPct: null },
      sku: 'SKU',
      dimension: 'margin',
      severity: 'high',
      zScore: 3,
    });
    const svc = makeService({
      prisma: { profitAnomaly: { findUnique } },
    });
    await expect(svc.explainAnomaly('attacker-tenant', 'an1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws NotFound when anomaly does not exist', async () => {
    const svc = makeService({
      prisma: { profitAnomaly: { findUnique: vi.fn().mockResolvedValue(null) } },
    });
    await expect(svc.explainAnomaly('t1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});
