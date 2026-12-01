import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/current-user.decorator';
import { ComplianceController } from './compliance.controller';
import { UpsertRetentionPolicyDto } from './dto/retention-policy.dto';

const user: AuthUser = {
  tenantId: 'tenant-from-jwt',
  userId: 'user-from-jwt',
  email: 'admin@example.test',
};
const policyId = '48f0eb22-aa49-458d-85a3-c7bbdab3913a';

function validationErrors(body: Record<string, unknown>) {
  return validateSync(plainToInstance(UpsertRetentionPolicyDto, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

function harness() {
  const retention = {
    upsertPolicy: vi.fn(async (input) => input),
    runPolicy: vi.fn(async () => ({ dataType: 'email_sends', deleted: 0 })),
  };
  const controller = new ComplianceController({} as any, retention as any, {} as any, {} as any);
  return { controller, retention };
}

describe('Compliance retention controller authority and validation', () => {
  it('accepts a bounded tenant-scoped policy', () => {
    expect(validationErrors({ dataType: 'email_sends', retentionDays: 30, enabled: true })).toEqual([]);
  });

  it.each([
    { dataType: 'access_logs', retentionDays: 30 },
    { dataType: 'email_sends', retentionDays: 0 },
    { dataType: 'email_sends', retentionDays: 3651 },
    { dataType: 'email_sends', retentionDays: 1.5 },
    { dataType: 'email_sends', retentionDays: 30, tenantId: 'forged-tenant' },
  ])('rejects unsafe or caller-controlled policy fields (%j)', (body) => {
    expect(validationErrors(body).length).toBeGreaterThan(0);
  });

  it('maps accepted fields explicitly and never trusts a body tenantId', async () => {
    const h = harness();
    await h.controller.upsertPolicy(user, {
      dataType: 'email_sends',
      retentionDays: 30,
      enabled: true,
      tenantId: 'forged-tenant',
    } as any);

    expect(h.retention.upsertPolicy).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      dataType: 'email_sends',
      retentionDays: 30,
      enabled: true,
    });
  });

  it('passes authenticated tenant ownership into manual execution', async () => {
    const h = harness();
    await h.controller.runPolicy(user, policyId);
    expect(h.retention.runPolicy).toHaveBeenCalledWith(user.tenantId, policyId);
  });
});
