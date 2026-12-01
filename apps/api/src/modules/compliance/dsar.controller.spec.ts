import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/current-user.decorator';
import { ComplianceController } from './compliance.controller';
import { CreateDsarRequestDto, RejectDsarRequestDto } from './dto/dsar.dto';

const user: AuthUser = {
  tenantId: 'tenant-from-jwt',
  userId: 'user-from-jwt',
  email: 'admin@example.test',
};
const requestId = '48f0eb22-aa49-458d-85a3-c7bbdab3913a';

function validateDto<T extends object>(type: new () => T, body: Record<string, unknown>) {
  return validateSync(plainToInstance(type, body), { whitelist: true, forbidNonWhitelisted: true });
}

function harness() {
  const dsar = {
    create: vi.fn(async (input) => input),
    processExport: vi.fn(async () => ({})),
    processDelete: vi.fn(async () => ({})),
    reject: vi.fn(async () => ({})),
  };
  const controller = new ComplianceController(dsar as any, {} as any, {} as any, {} as any);
  return { controller, dsar };
}

describe('Compliance DSAR controller authority and validation', () => {
  it('accepts a valid DSAR request', () => {
    expect(validateDto(CreateDsarRequestDto, {
      subjectEmail: 'subject@example.test',
      type: 'delete',
      reason: 'Verified request',
    })).toEqual([]);
  });

  it.each([
    { subjectEmail: 'not-an-email', type: 'delete' },
    { subjectEmail: 'subject@example.test', type: 'unknown' },
    { subjectEmail: 'subject@example.test', type: 'delete', tenantId: 'forged-tenant' },
    { subjectEmail: 'subject@example.test', type: 'delete', requestedBy: 'forged-user' },
  ])('rejects malformed or caller-controlled identity fields (%j)', (body) => {
    expect(validateDto(CreateDsarRequestDto, body).length).toBeGreaterThan(0);
  });

  it('maps body fields explicitly and always derives tenant and requester from JWT', async () => {
    const h = harness();
    await h.controller.createDsar(user, {
      subjectEmail: 'subject@example.test',
      type: 'delete',
      reason: 'Verified request',
      tenantId: 'forged-tenant',
      requestedBy: 'forged-user',
    } as any);

    expect(h.dsar.create).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      requestedBy: user.userId,
      subjectEmail: 'subject@example.test',
      type: 'delete',
      reason: 'Verified request',
    });
  });

  it('passes tenant authority through every request operation', async () => {
    const h = harness();
    await h.controller.processExport(user, requestId);
    await h.controller.processDelete(user, requestId);
    await h.controller.rejectDsar(user, requestId, { reason: 'not verified' });

    expect(h.dsar.processExport).toHaveBeenCalledWith(user.tenantId, requestId);
    expect(h.dsar.processDelete).toHaveBeenCalledWith(user.tenantId, requestId);
    expect(h.dsar.reject).toHaveBeenCalledWith(user.tenantId, requestId, 'not verified');
  });

  it('requires a non-empty bounded rejection reason', () => {
    expect(validateDto(RejectDsarRequestDto, { reason: 'not verified' })).toEqual([]);
    expect(validateDto(RejectDsarRequestDto, { reason: '' }).length).toBeGreaterThan(0);
    expect(validateDto(RejectDsarRequestDto, { reason: 'x'.repeat(2001) }).length).toBeGreaterThan(0);
  });
});
