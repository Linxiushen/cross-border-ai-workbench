import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RetentionService } from './retention.service';

const policyId = '48f0eb22-aa49-458d-85a3-c7bbdab3913a';

function policy(overrides: Record<string, unknown> = {}) {
  return {
    id: policyId,
    tenantId: 'tenant-a',
    dataType: 'email_sends',
    retentionDays: 30,
    enabled: true,
    ...overrides,
  };
}

function harness() {
  const deletionResult = () => Promise.resolve({ count: 2 });
  const prisma: any = {
    retentionPolicy: {
      upsert: vi.fn(async ({ create }: any) => ({ id: policyId, ...create })),
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
    },
    accessAuditLog: { deleteMany: vi.fn(deletionResult) },
    modelUsage: { deleteMany: vi.fn(deletionResult) },
    alertLog: { deleteMany: vi.fn(deletionResult) },
    emailSend: { deleteMany: vi.fn(deletionResult) },
    notification: { deleteMany: vi.fn(deletionResult) },
    workflowRun: { deleteMany: vi.fn(deletionResult) },
    ingestionJob: { deleteMany: vi.fn(deletionResult) },
    toolCache: { deleteMany: vi.fn(deletionResult) },
  };
  const service = new RetentionService(prisma);
  const deleteMocks = [
    prisma.accessAuditLog.deleteMany,
    prisma.modelUsage.deleteMany,
    prisma.alertLog.deleteMany,
    prisma.emailSend.deleteMany,
    prisma.notification.deleteMany,
    prisma.workflowRun.deleteMany,
    prisma.ingestionJob.deleteMany,
    prisma.toolCache.deleteMany,
  ];
  return { service, prisma, deleteMocks };
}

describe('RetentionService tenant isolation', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('exposes and accepts only data types whose deletes can be tenant-scoped', async () => {
    const h = harness();
    expect(h.service.supportedDataTypes()).toEqual([
      'email_sends',
      'notifications',
      'workflow_runs',
      'ingestion_jobs',
    ]);

    await expect(h.service.upsertPolicy({ tenantId: 'tenant-a', dataType: 'access_logs', retentionDays: 30 }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(h.prisma.retentionPolicy.upsert).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, 3651, Number.NaN])('rejects an unsafe retention period (%s)', async (retentionDays) => {
    const h = harness();
    await expect(h.service.upsertPolicy({ tenantId: 'tenant-a', dataType: 'email_sends', retentionDays }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(h.prisma.retentionPolicy.upsert).not.toHaveBeenCalled();
  });

  it('stores and lists only the caller tenant policy', async () => {
    const h = harness();
    await h.service.upsertPolicy({ tenantId: 'tenant-a', dataType: 'email_sends', retentionDays: 90, enabled: false });
    expect(h.prisma.retentionPolicy.upsert).toHaveBeenCalledWith({
      where: { tenantId_dataType: { tenantId: 'tenant-a', dataType: 'email_sends' } },
      create: { tenantId: 'tenant-a', dataType: 'email_sends', retentionDays: 90, enabled: false },
      update: { retentionDays: 90, enabled: false },
    });

    await h.service.list('tenant-a');
    expect(h.prisma.retentionPolicy.findMany).toHaveBeenLastCalledWith({
      where: { tenantId: 'tenant-a' },
      orderBy: { dataType: 'asc' },
    });
  });

  it('returns not found for a foreign policy without invoking any executor', async () => {
    const h = harness();
    h.prisma.retentionPolicy.findFirst.mockResolvedValue(null);

    await expect(h.service.runPolicy('tenant-a', policyId)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.prisma.retentionPolicy.findFirst).toHaveBeenCalledWith({ where: { id: policyId, tenantId: 'tenant-a' } });
    for (const deleteMany of h.deleteMocks) expect(deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.retentionPolicy.update).not.toHaveBeenCalled();
  });

  it.each([
    ['email_sends', 'emailSend'],
    ['notifications', 'notification'],
    ['workflow_runs', 'workflowRun'],
    ['ingestion_jobs', 'ingestionJob'],
  ])('always adds tenantId to %s deletion', async (dataType, delegate) => {
    const h = harness();
    h.prisma.retentionPolicy.findFirst.mockResolvedValue(policy({ dataType }));

    await h.service.runPolicy('tenant-a', policyId);

    expect(h.prisma[delegate].deleteMany).toHaveBeenCalledOnce();
    expect(h.prisma[delegate].deleteMany.mock.calls[0][0].where).toMatchObject({ tenantId: 'tenant-a' });
  });

  it('refuses a legacy tenant policy for a globally scoped table', async () => {
    const h = harness();
    h.prisma.retentionPolicy.findFirst.mockResolvedValue(policy({ dataType: 'access_logs' }));

    await expect(h.service.runPolicy('tenant-a', policyId)).rejects.toBeInstanceOf(BadRequestException);
    expect(h.prisma.accessAuditLog.deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.retentionPolicy.update).not.toHaveBeenCalled();
  });

  it('blocks invalid persisted periods before deletion', async () => {
    const h = harness();
    h.prisma.retentionPolicy.findFirst.mockResolvedValue(policy({ retentionDays: 0 }));

    await expect(h.service.runPolicy('tenant-a', policyId)).rejects.toBeInstanceOf(BadRequestException);
    for (const deleteMany of h.deleteMocks) expect(deleteMany).not.toHaveBeenCalled();
  });

  it('keeps unscoped cleanup behind the scheduled system runner', async () => {
    const h = harness();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    h.prisma.retentionPolicy.findMany.mockResolvedValue([
      policy({ tenantId: null, dataType: 'access_logs', retentionDays: 30 }),
    ]);

    await expect(h.service.runAll()).resolves.toEqual({ ran: 1, totalDeleted: 2 });
    expect(h.prisma.accessAuditLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: expect.any(Date) } },
    });
    expect(h.prisma.retentionPolicy.update).toHaveBeenCalledWith({
      where: { id: policyId },
      data: { lastRunAt: expect.any(Date), lastDeletedCount: 2 },
    });
  });

  it('does not let a legacy tenant policy reach a system-only executor during scheduled cleanup', async () => {
    const h = harness();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    h.prisma.retentionPolicy.findMany.mockResolvedValue([
      policy({ tenantId: 'tenant-a', dataType: 'access_logs', retentionDays: 30 }),
    ]);

    await expect(h.service.runAll()).resolves.toEqual({ ran: 1, totalDeleted: 0 });
    expect(h.prisma.accessAuditLog.deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.retentionPolicy.update).not.toHaveBeenCalled();
  });
});
