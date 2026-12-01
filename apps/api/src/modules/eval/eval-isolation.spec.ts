import { describe, expect, it, vi } from 'vitest';
import { EvalService } from './eval.service';

function setup() {
  const prisma = {
    evalDataset: { findUnique: vi.fn(), findFirst: vi.fn() },
    evalRun: { create: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 0 }), findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
  };
  return { prisma, service: new EvalService(prisma as any, {} as any) };
}

describe('evaluation tenant isolation', () => {
  it('does not execute another tenant’s private dataset', async () => {
    const { prisma, service } = setup();
    prisma.evalDataset.findUnique.mockResolvedValue({ id: 'private', tenantId: 'victim', isPublic: false, cases: [] });
    await expect(service.run({ tenantId: 'caller', userId: 'user', datasetId: 'private' })).rejects.toMatchObject({ status: 404 });
    expect(prisma.evalRun.create).not.toHaveBeenCalled();
  });

  it('does not return a run outside the current tenant', async () => {
    const { prisma, service } = setup();
    prisma.evalRun.findFirst.mockResolvedValue(null);
    await expect(service.getRun('caller', 'victim-run')).rejects.toMatchObject({ status: 404 });
    expect(prisma.evalRun.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'victim-run', tenantId: 'caller' } }));
  });

  it('does not expose unrelated global or tenant runs in listings', async () => {
    const { prisma, service } = setup(); await service.listRuns('caller');
    expect(prisma.evalRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'caller' } }));
  });

  it('compares public dataset results only within the caller tenant', async () => {
    const { prisma, service } = setup();
    prisma.evalDataset.findFirst.mockResolvedValue({ id: 'public' });
    await service.detectRegression('caller', 'public');
    expect(prisma.evalRun.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { datasetId: 'public', tenantId: 'caller', status: 'done' } }));
  });

  it('rejects private regression datasets before querying any runs', async () => {
    const { prisma, service } = setup(); prisma.evalDataset.findFirst.mockResolvedValue(null);
    await expect(service.detectRegression('caller', 'private')).rejects.toMatchObject({ status: 404 });
    expect(prisma.evalRun.findMany).not.toHaveBeenCalled();
  });
});
