import { Prisma } from '@prisma/client';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DsarService } from './dsar.service';

const requestId = '48f0eb22-aa49-458d-85a3-c7bbdab3913a';
const subjectUserId = '93388635-938a-42fb-b320-37a9e328a48e';
const tenantId = 'tenant-a';
const subjectEmail = 'subject@example.test';

function requestRow(overrides: Record<string, unknown> = {}) {
  return {
    id: requestId,
    tenantId,
    subjectEmail,
    subjectUserId,
    type: 'delete',
    status: 'received',
    ...overrides,
  };
}

function subjectUser() {
  return {
    id: subjectUserId,
    email: subjectEmail,
    displayName: 'Subject',
    locale: 'en',
    timezone: 'UTC',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    lastLoginAt: null,
  };
}

function harness() {
  const prisma: any = {
    complianceDsarRequest: {
      create: vi.fn(async ({ data }: any) => ({ id: requestId, ...data })),
      findFirst: vi.fn(async () => requestRow()),
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    user: {
      findFirst: vi.fn(async () => subjectUser()),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    conversation: { findMany: vi.fn(async () => [{ id: 'conversation-a' }]) },
    userMemory: {
      findMany: vi.fn(async () => [{ key: 'preference', value: 'value', category: 'preference' }]),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    emailContact: {
      findMany: vi.fn(async () => [{ id: 'contact-a' }]),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    consentRecord: {
      findMany: vi.fn(async () => [{ id: 'consent-a' }]),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    amazonOrder: {
      findMany: vi.fn(async () => [{ amazonOrderId: 'order-a' }]),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return { service: new DsarService(prisma), prisma };
}

describe('DsarService tenant isolation', () => {
  it('resolves a subject only by normalized email within the caller tenant', async () => {
    const h = harness();
    await h.service.create({
      tenantId,
      requestedBy: 'requester-a',
      subjectEmail: ' Subject@Example.Test ',
      type: 'export',
      reason: 'access request',
    });

    expect(h.prisma.user.findFirst).toHaveBeenCalledWith({
      where: { tenantId, email: subjectEmail },
      select: { id: true },
    });
    expect(h.prisma.complianceDsarRequest.create.mock.calls[0][0].data).toMatchObject({
      tenantId,
      requestedBy: 'requester-a',
      subjectEmail,
      subjectUserId,
      type: 'export',
    });
  });

  it('does not attach a same-email user from another tenant', async () => {
    const h = harness();
    h.prisma.user.findFirst.mockResolvedValue(null);

    await h.service.create({ tenantId, requestedBy: 'requester-a', subjectEmail, type: 'delete' });

    expect(h.prisma.user.findFirst).toHaveBeenCalledWith({
      where: { tenantId, email: subjectEmail },
      select: { id: true },
    });
    expect(h.prisma.complianceDsarRequest.create.mock.calls[0][0].data.subjectUserId).toBeNull();
  });

  it('treats a foreign request id as not found', async () => {
    const h = harness();
    h.prisma.complianceDsarRequest.findFirst.mockResolvedValue(null);

    await expect(h.service.get(tenantId, requestId)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.prisma.complianceDsarRequest.findFirst).toHaveBeenCalledWith({ where: { id: requestId, tenantId } });
  });

  it('rejects a legacy request whose linked user is not owned by the tenant before exporting data', async () => {
    const h = harness();
    h.prisma.user.findFirst.mockResolvedValue(null);

    await expect(h.service.processExport(tenantId, requestId)).rejects.toBeInstanceOf(NotFoundException);

    expect(h.prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: subjectUserId, tenantId, email: subjectEmail },
    }));
    expect(h.prisma.complianceDsarRequest.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.conversation.findMany).not.toHaveBeenCalled();
    expect(h.prisma.emailContact.findMany).not.toHaveBeenCalled();
  });

  it('keeps every export read and request mutation tenant-scoped', async () => {
    const h = harness();
    const result = await h.service.processExport(tenantId, requestId);

    expect(result.summary).toMatchObject({ user: 1, conversations: 1, memories: 1, emailContacts: 1, amazonOrders: 1, consentRecords: 1 });
    expect(h.prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: subjectUserId, tenantId, email: subjectEmail } }));
    expect(h.prisma.conversation.findMany.mock.calls[0][0].where).toEqual({ tenantId, userId: subjectUserId });
    expect(h.prisma.userMemory.findMany.mock.calls[0][0].where).toEqual({ tenantId, userId: subjectUserId });
    expect(h.prisma.emailContact.findMany).toHaveBeenCalledWith({ where: { tenantId, email: subjectEmail } });
    expect(h.prisma.amazonOrder.findMany.mock.calls[0][0].where).toEqual({ account: { tenantId }, buyerEmail: subjectEmail });
    expect(h.prisma.consentRecord.findMany).toHaveBeenCalledWith({ where: { tenantId, email: subjectEmail } });
    for (const call of h.prisma.complianceDsarRequest.updateMany.mock.calls) {
      expect(call[0].where).toEqual({ id: requestId, tenantId });
    }
  });

  it('rejects a foreign linked user before any delete or anonymization', async () => {
    const h = harness();
    h.prisma.user.findFirst.mockResolvedValue(null);

    await expect(h.service.processDelete(tenantId, requestId)).rejects.toBeInstanceOf(NotFoundException);

    expect(h.prisma.complianceDsarRequest.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.emailContact.deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.consentRecord.deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.userMemory.deleteMany).not.toHaveBeenCalled();
    expect(h.prisma.user.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.amazonOrder.updateMany).not.toHaveBeenCalled();
  });

  it('tenant-scopes every delete and rechecks ownership during user anonymization', async () => {
    const h = harness();
    const result = await h.service.processDelete(tenantId, requestId);

    expect(result.summary).toEqual({
      emailContacts: 1,
      consentRecords: 1,
      memories: 1,
      userAnonymized: 1,
      ordersAnonymized: 1,
    });
    expect(h.prisma.emailContact.deleteMany).toHaveBeenCalledWith({ where: { tenantId, email: subjectEmail } });
    expect(h.prisma.consentRecord.deleteMany).toHaveBeenCalledWith({ where: { tenantId, email: subjectEmail } });
    expect(h.prisma.userMemory.deleteMany).toHaveBeenCalledWith({ where: { tenantId, userId: subjectUserId } });
    expect(h.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: subjectUserId, tenantId, email: subjectEmail },
      data: {
        email: `deleted-${subjectUserId}@anonymized.local`,
        displayName: 'Deleted User',
        phone: null,
        avatarUrl: null,
        status: 'disabled',
      },
    });
    expect(h.prisma.amazonOrder.updateMany).toHaveBeenCalledWith({
      where: { account: { tenantId }, buyerEmail: subjectEmail },
      data: { buyerEmail: null, buyerName: null, shippingAddress: Prisma.DbNull },
    });
    for (const call of h.prisma.complianceDsarRequest.updateMany.mock.calls) {
      expect(call[0].where).toEqual({ id: requestId, tenantId });
    }
  });

  it('fails closed if the subject changes before the scoped anonymization update', async () => {
    const h = harness();
    h.prisma.user.updateMany.mockResolvedValue({ count: 0 });

    await expect(h.service.processDelete(tenantId, requestId)).rejects.toBeInstanceOf(NotFoundException);

    expect(h.prisma.user.updateMany.mock.calls[0][0].where).toEqual({ id: subjectUserId, tenantId, email: subjectEmail });
    expect(h.prisma.amazonOrder.updateMany).not.toHaveBeenCalled();
  });

  it('does not mutate a foreign request when rejecting it', async () => {
    const h = harness();
    h.prisma.complianceDsarRequest.findFirst.mockResolvedValue(null);

    await expect(h.service.reject(tenantId, requestId, 'not verified')).rejects.toBeInstanceOf(NotFoundException);
    expect(h.prisma.complianceDsarRequest.updateMany).not.toHaveBeenCalled();
  });
});
