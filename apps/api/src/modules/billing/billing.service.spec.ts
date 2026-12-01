import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { BillingService } from './billing.service';
import { QuotaService } from './quota.service';
import { BillingEventStore } from './event-store.service';

/**
 * Integration test: billing ledger consistency under concurrency.
 *
 * 跑这个测试需要：
 *  - 隔离的真实 Postgres (必须显式设置 TEST_DATABASE_URL；不会回退开发库)
 *  - 表已 migrate
 *
 * 关键不变量：
 *   ∑(delta) == latest balanceAfter
 *   并发 hold 不会让 balance 变负
 *   revertedHold 之后额度恢复
 */

const TEST_DB = process.env.TEST_DATABASE_URL;

describe('BillingService — commit retry and stale state protection', () => {
  const makeService = () => {
    const hold = { id: 'hold', tenantId: 'tenant', amount: 50, status: 'held', refType: 'image_job', refId: 'job' };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ balance_after: 1000 }]),
      creditHold: { findUnique: vi.fn().mockResolvedValue(hold), update: vi.fn().mockResolvedValue({}), count: vi.fn().mockResolvedValue(1) },
      creditLedgerEntry: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 1n, delta: -50, balanceAfter: 950 }) },
    };
    const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
    const quota = { accumulate: vi.fn().mockResolvedValue(undefined) };
    const events = { append: vi.fn().mockResolvedValue({ seq: 1n, deduped: false }) };
    return { billing: new BillingService(prisma as any, quota as any, events as any), tx, prisma, quota, events, hold };
  };

  it.each([-1, 0.5, NaN, Infinity])('rejects invalid actualAmount %s before any transaction', async (amount) => {
    const { billing, prisma } = makeService();
    await expect(billing.commitHold('hold', amount)).rejects.toThrow(/non-negative integer/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rechecks hold after locking; a concurrent release cannot be charged', async () => {
    const { billing, tx, quota, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValueOnce(hold).mockResolvedValueOnce({ ...hold, status: 'reverted' });
    await expect(billing.commitHold('hold')).rejects.toThrow('hold status=reverted');
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(quota.accumulate).not.toHaveBeenCalled();
  });

  it('replays the original ledger and amount without changing quota or ledger', async () => {
    const { billing, tx, quota, events, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValue({ ...hold, status: 'committed' });
    const original = { id: 7n, delta: -12, balanceAfter: 988, metadata: { holdId: hold.id } };
    tx.creditLedgerEntry.findFirst.mockResolvedValue(original);
    const replay = await billing.commitHold(hold.id, 50);
    expect(replay.entry).toEqual(original);
    expect(replay.charge).toBe(12);
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(tx.creditHold.update).not.toHaveBeenCalled();
    expect(tx.creditHold.count).not.toHaveBeenCalled();
    expect(quota.accumulate).not.toHaveBeenCalled();
    expect(events.append).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'ledger:7', creditsDelta: -12 }));
  });

  it('can replay committed legacy holds without exact hold metadata', async () => {
    const { billing, tx, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValue({ ...hold, status: 'committed' });
    tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    tx.creditLedgerEntry.findMany.mockResolvedValue([{ id: 8n, delta: -50, balanceAfter: 950, metadata: null }]);
    expect((await billing.commitHold(hold.id)).entry.id).toBe(8n);
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
  });

  it('rejects legacy replay when several committed holds share the same reference', async () => {
    const { billing, tx, quota, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValue({ ...hold, status: 'committed' });
    tx.creditHold.count.mockResolvedValue(2);
    tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    await expect(billing.commitHold(hold.id)).rejects.toThrow(/reconciliation required/);
    expect(tx.creditLedgerEntry.findMany).not.toHaveBeenCalled();
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(quota.accumulate).not.toHaveBeenCalled();
  });

  it('rejects legacy replay when one hold has multiple historical debit candidates', async () => {
    const { billing, tx, quota, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValue({ ...hold, status: 'committed' });
    tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    tx.creditLedgerEntry.findMany.mockResolvedValue([{ id: 8n, delta: -10 }, { id: 9n, delta: -20 }]);
    await expect(billing.commitHold(hold.id)).rejects.toThrow(/reconciliation required/);
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(quota.accumulate).not.toHaveBeenCalled();
  });

  it('fails closed when a committed hold has no ledger evidence', async () => {
    const { billing, tx, quota, hold } = makeService();
    tx.creditHold.findUnique.mockResolvedValue({ ...hold, status: 'committed' });
    tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    await expect(billing.commitHold(hold.id)).rejects.toThrow(/reconciliation required/);
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(quota.accumulate).not.toHaveBeenCalled();
  });
});

describe.skipIf(!TEST_DB)('BillingService — ledger consistency', () => {
  let prisma: PrismaClient;
  let billing: BillingService;
  let tenantId: string;
  let userId: string;
  const testTenantIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DB } } });
    billing = new BillingService(
      prisma as any,
      new QuotaService(prisma as any) as any,
      new BillingEventStore(prisma as any) as any,
    );
    const t = await prisma.tenant.create({ data: { name: 'test-tenant-' + Date.now() } });
    tenantId = t.id;
    testTenantIds.push(t.id);
    const u = await prisma.user.create({
      data: { tenantId: t.id, email: `test-${Date.now()}@neptune.local`, passwordHash: 'x' },
    });
    userId = u.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    // A failed setup must never turn an undefined tenant filter into a global delete.
    try {
      for (const id of testTenantIds) {
        await prisma.creditLedgerEntry.deleteMany({ where: { tenantId: id } });
        await prisma.creditHold.deleteMany({ where: { tenantId: id } });
        await prisma.creditUsageDaily.deleteMany({ where: { tenantId: id } });
        if (id === tenantId && userId) await prisma.user.delete({ where: { id: userId } });
        await prisma.tenant.delete({ where: { id } });
      }
    } finally { await prisma.$disconnect(); }
  });

  it('grants gift credits → balance updates', async () => {
    await billing.grantGift(tenantId, userId, 1000, 'test-grant');
    expect(await billing.getBalance(tenantId)).toBe(1000);
  });

  it('refuses hold when amount > available', async () => {
    await expect(
      billing.createHold(tenantId, 999_999, 'image_job', crypto.randomUUID()),
    ).rejects.toThrow(/quota|Insufficient/);
  });

  it('commit reduces balance by exact amount', async () => {
    const before = await billing.getBalance(tenantId);
    const { holdId } = await billing.createHold(tenantId, 50, 'image_job', crypto.randomUUID());
    expect(await billing.getBalance(tenantId)).toBe(before); // 仅 hold，未扣
    await billing.commitHold(holdId);
    expect(await billing.getBalance(tenantId)).toBe(before - 50);
  });

  it('revert restores availability', async () => {
    const before = await billing.getBalance(tenantId);
    const { holdId } = await billing.createHold(tenantId, 100, 'image_job', crypto.randomUUID());
    await billing.revertHold(holdId);
    // balance 没变（只是 hold 释放）
    expect(await billing.getBalance(tenantId)).toBe(before);
    // 再 hold 同额度应成功
    const r = await billing.createHold(tenantId, 100, 'image_job', crypto.randomUUID());
    expect(r.holdId).toBeDefined();
    await billing.revertHold(r.holdId);
  });

  it('invariant: sum(delta) == latest balanceAfter', async () => {
    const rows = await prisma.creditLedgerEntry.findMany({ where: { tenantId }, orderBy: { id: 'asc' } });
    const sum = rows.reduce((s, r) => s + r.delta, 0);
    const last = rows[rows.length - 1];
    expect(sum).toBe(last.balanceAfter);
  });

  it('concurrent holds don\'t over-allocate', async () => {
    const { id } = await prisma.tenant.create({ data: { name: 'credit-contention-' + crypto.randomUUID() } });
    testTenantIds.push(id);
    await billing.grantGift(id, null, 200, 'concurrency-test');
    expect(await billing.getBalance(id)).toBe(200);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => billing.createHold(id, 50, 'image_job', crypto.randomUUID())),
    );
    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(succeeded).toHaveLength(4);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toHaveProperty('message', expect.stringContaining('Insufficient credits'));

    const active = await prisma.creditHold.findMany({ where: { tenantId: id, status: 'held' } });
    expect(active.map((hold) => hold.id).sort()).toEqual(succeeded.map((r) => r.value.holdId).sort());
    expect(active.reduce((sum, hold) => sum + hold.amount, 0)).toBe(200);
    expect(await billing.getBalance(id)).toBe(200);
    await expect(billing.createHold(id, 1, 'image_job', crypto.randomUUID())).rejects.toThrow(/Insufficient credits/);

    await Promise.all(active.map((hold) => billing.revertHold(hold.id)));
    expect(await prisma.creditHold.count({ where: { tenantId: id, status: 'reverted' } })).toBe(4);
    expect(await prisma.creditHold.count({ where: { tenantId: id, status: 'held' } })).toBe(0);
    const restored = await billing.createHold(id, 200, 'image_job', crypto.randomUUID());
    await billing.revertHold(restored.holdId);
    expect(await billing.getBalance(id)).toBe(200);
  });
});
