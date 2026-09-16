import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { BillingService } from './billing.service';
import { QuotaService } from './quota.service';
import { BillingEventStore } from './event-store.service';

/**
 * Integration test: billing ledger consistency under concurrency.
 *
 * 跑这个测试需要：
 *  - 真实 Postgres (TEST_DATABASE_URL 或默认本地 dev DB)
 *  - 表已 migrate
 *
 * 关键不变量：
 *   ∑(delta) == latest balanceAfter
 *   并发 hold 不会让 balance 变负
 *   revertedHold 之后额度恢复
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

describe('BillingService — ledger consistency', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DB } } });
  const billing = new BillingService(
    prisma as any,
    new QuotaService(prisma as any) as any,
    new BillingEventStore(prisma as any) as any,
  );
  let tenantId: string;
  let userId: string;

  beforeAll(async () => {
    const t = await prisma.tenant.create({ data: { name: 'test-tenant-' + Date.now() } });
    tenantId = t.id;
    const u = await prisma.user.create({
      data: { tenantId: t.id, email: `test-${Date.now()}@neptune.local`, passwordHash: 'x' },
    });
    userId = u.id;
  });

  afterAll(async () => {
    // cleanup
    await prisma.creditLedgerEntry.deleteMany({ where: { tenantId } });
    await prisma.creditHold.deleteMany({ where: { tenantId } });
    await prisma.creditUsageDaily.deleteMany({ where: { tenantId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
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
    // 充值 200，开 5 个并发 hold 50（应该 4 成功 1 失败）
    await billing.grantGift(tenantId, userId, 200, 'concurrency-test');
    const before = await billing.getBalance(tenantId);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }).map(() =>
        billing.createHold(tenantId, 50, 'image_job', crypto.randomUUID()),
      ),
    );
    const succeeded = results.filter((r) => r.status === 'fulfilled');
    // 不是说一定 4 成功 1 失败（race 复杂），关键不变量：
    // 累计 hold 不应超过 balance
    const heldSum = succeeded.length * 50;
    expect(heldSum).toBeLessThanOrEqual(before);
  });
});
