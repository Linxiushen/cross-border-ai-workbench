import { describe, it, expect, vi } from 'vitest';
import { ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { PpcAutopilotService } from './ppc-autopilot.service';

/**
 * Pure-unit smoke. All Prisma + LLM dependencies are mocked.
 * Covers: createGoal tenant boundary, listDecisions filtering,
 * applyDecision cross-tenant rejection, rejectDecision lifecycle.
 */

function makeService(opts: { prisma?: any; structured?: any } = {}) {
  const prisma = opts.prisma ?? {
    amazonAdCampaign: {
      findUnique: vi.fn().mockResolvedValue({
        account: { tenantId: 't1' },
      }),
    },
    ppcGoal: {
      create: vi.fn(async ({ data }: any) => ({ id: 'g-1', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    ppcDecision: {
      create: vi.fn(async ({ data }: any) => ({ id: 'd-1', ...data })),
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      update: vi.fn(async ({ data }: any) => ({ ...data })),
    },
  };
  const structured = opts.structured ?? {
    completeZod: vi.fn().mockResolvedValue({ ok: false, error: 'mocked-no-llm' }),
  };
  return new PpcAutopilotService(prisma as any, structured as any);
}

describe('PpcAutopilotService — createGoal tenant guard', () => {
  it('rejects when target campaign belongs to another tenant', async () => {
    const svc = makeService({
      prisma: {
        amazonAdCampaign: {
          findUnique: vi.fn().mockResolvedValue({ account: { tenantId: 'other-tenant' } }),
        },
        ppcGoal: { create: vi.fn() },
      },
    });
    await expect(
      svc.createGoal('my-tenant', {
        campaignId: 'camp-X',
        objective: 'acos' as any,
        target: 25,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects when campaign does not exist', async () => {
    const svc = makeService({
      prisma: {
        amazonAdCampaign: { findUnique: vi.fn().mockResolvedValue(null) },
        ppcGoal: { create: vi.fn() },
      },
    });
    await expect(
      svc.createGoal('t1', { campaignId: 'gone', objective: 'acos' as any, target: 25 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('creates goal with tenantId derived from caller, not from body', async () => {
    const create = vi.fn(async ({ data }: any) => ({ id: 'g-1', ...data }));
    const svc = makeService({
      prisma: {
        amazonAdCampaign: {
          findUnique: vi.fn().mockResolvedValue({ account: { tenantId: 't1' } }),
        },
        ppcGoal: { create },
      },
    });
    await svc.createGoal('t1', {
      campaignId: 'c1',
      objective: 'acos' as any,
      target: 25,
      guardrails: { maxBidChangePct: 0.3 } as any,
    });
    expect(create.mock.calls[0][0].data.tenantId).toBe('t1');
    expect(create.mock.calls[0][0].data.campaignId).toBe('c1');
    expect(create.mock.calls[0][0].data.objective).toBe('acos');
  });
});

describe('PpcAutopilotService — listDecisions', () => {
  it('always scopes where by tenantId', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const svc = makeService({
      prisma: { ppcDecision: { findMany, count } },
    });
    await svc.listDecisions('tenant-Q', { goalId: 'g-x', status: 'pending', limit: 10 });
    expect(findMany.mock.calls[0][0].where).toEqual({
      tenantId: 'tenant-Q',
      goalId: 'g-x',
      status: 'pending',
    });
    expect(count.mock.calls[0][0].where.tenantId).toBe('tenant-Q');
    expect(findMany.mock.calls[0][0].take).toBe(10);
  });

  it('caps limit at 200 even when caller asks for 9999', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const svc = makeService({
      prisma: { ppcDecision: { findMany, count: vi.fn().mockResolvedValue(0) } },
    });
    await svc.listDecisions('t1', { limit: 9999 } as any);
    expect(findMany.mock.calls[0][0].take).toBe(200);
  });
});

describe('PpcAutopilotService — applyDecision / rejectDecision', () => {
  it('applyDecision rejects cross-tenant access', async () => {
    const svc = makeService({
      prisma: {
        ppcDecision: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 'tenant-A', status: 'pending' }),
        },
      },
    });
    await expect(svc.applyDecision('tenant-B', 'd1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('applyDecision is idempotent for already-applied row', async () => {
    const appliedAt = new Date();
    const update = vi.fn();
    const svc = makeService({
      prisma: {
        ppcDecision: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 't1', status: 'applied', appliedAt }),
          update,
        },
      },
    });
    const r = await svc.applyDecision('t1', 'd1');
    expect(r.appliedAt).toBe(appliedAt);
    expect(update).not.toHaveBeenCalled();
  });

  it('applyDecision rejects already-rejected row', async () => {
    const svc = makeService({
      prisma: {
        ppcDecision: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 't1', status: 'rejected' }),
        },
      },
    });
    await expect(svc.applyDecision('t1', 'd1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejectDecision blocks rejecting an already-applied decision', async () => {
    const svc = makeService({
      prisma: {
        ppcDecision: {
          findUnique: vi.fn().mockResolvedValue({ id: 'd1', tenantId: 't1', status: 'applied' }),
          update: vi.fn(),
        },
      },
    });
    await expect(svc.rejectDecision('t1', 'd1')).rejects.toBeInstanceOf(BadRequestException);
  });
});
