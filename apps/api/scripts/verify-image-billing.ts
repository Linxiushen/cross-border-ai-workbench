/** Local PostgreSQL verification: real transactions, isolated disposable tenants,
 * no provider/model/network calls, no migration or changes to existing tenants.
 * Run from apps/api: node --env-file=.env --import tsx scripts/verify-image-billing.ts */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/common/prisma.service';
import { BillingService } from '../src/modules/billing/billing.service';
import { QuotaService } from '../src/modules/billing/quota.service';

let currentCheck = 'setup';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('An explicitly configured local PostgreSQL database is required');
  }
  const prisma = new PrismaService();
  // Keep events outside this check: the subject is the transactional ledger,
  // hold and quota, with no asynchronous event projection or webhook side effect.
  const billing = new BillingService(prisma, new QuotaService(prisma), { append: async () => ({ seq: 0n, deduped: false }) } as any);
  const tenantIds: string[] = [];
  const checks: string[] = [];
  try {
    const tenant = await prisma.tenant.create({ data: { name: `Billing verification ${randomUUID()}`, plan: 'enterprise' } });
    tenantIds.push(tenant.id);
    const tenantId = tenant.id;
    const userId = randomUUID();
    await prisma.user.create({ data: { id: userId, tenantId, email: `${userId}@billing-verification.invalid` } });
    await billing.grantGift(tenantId, userId, 10_000, `verification-${randomUUID()}`);
    const usage = async () => (await prisma.creditUsageDaily.aggregate({ where: { tenantId }, _sum: { totalSpent: true } }))._sum.totalSpent ?? 0;
    const consumes = (refId: string) => prisma.creditLedgerEntry.findMany({ where: { tenantId, refId, reason: 'consume' } });

    currentCheck = 'same-hold concurrent commit';
    const firstRef = randomUUID();
    const first = await billing.createHold(tenantId, 37, 'image_job', firstRef);
    const before = await billing.getBalance(tenantId);
    const usageBefore = await usage();
    const concurrentCommits = await Promise.allSettled(Array.from({ length: 20 }, () => billing.commitHold(first.holdId)));
    const firstFailure = concurrentCommits.find((row) => row.status === 'rejected');
    if (firstFailure?.status === 'rejected') throw firstFailure.reason;
    const commits = concurrentCommits.map((row) => (row as PromiseFulfilledResult<Awaited<ReturnType<typeof billing.commitHold>>>).value);
    assert.equal(new Set(commits.map((row) => row.entry.id.toString())).size, 1);
    assert.equal((await consumes(firstRef)).length, 1);
    assert.equal(await billing.getBalance(tenantId), before - 37);
    assert.equal(await usage(), usageBefore + 37);
    assert.deepEqual(commits[0].entry.metadata, { holdId: first.holdId });
    checks.push(currentCheck);

    currentCheck = 'partial charge replay preserves original debit';
    const partialRef = randomUUID();
    const partial = await billing.createHold(tenantId, 25, 'image_job', partialRef);
    const charged = await billing.commitHold(partial.holdId, 9);
    const replay = await billing.commitHold(partial.holdId, 25);
    assert.equal(charged.entry.id, replay.entry.id);
    assert.equal(replay.charge, 9);
    assert.equal((await consumes(partialRef)).length, 1);
    checks.push(currentCheck);

    currentCheck = 'invalid actual charges cannot mutate a reservation';
    const invalid = await billing.createHold(tenantId, 10, 'image_job', randomUUID());
    for (const amount of [-1, 0.5, NaN, Infinity, 11]) await assert.rejects(() => billing.commitHold(invalid.holdId, amount));
    assert.equal((await prisma.creditHold.findUniqueOrThrow({ where: { id: invalid.holdId } })).status, 'held');
    await billing.revertHold(invalid.holdId);
    checks.push(currentCheck);

    currentCheck = 'commit versus revert has exactly one winner';
    for (let index = 0; index < 12; index++) {
      const refId = randomUUID();
      const hold = await billing.createHold(tenantId, 7, 'image_job', refId);
      const [commit, revert] = await Promise.allSettled([billing.commitHold(hold.holdId), billing.revertHold(hold.holdId)]);
      const state = await prisma.creditHold.findUniqueOrThrow({ where: { id: hold.holdId } });
      assert.equal(revert.status, 'fulfilled');
      if (state.status === 'committed') {
        assert.equal(commit.status, 'fulfilled');
        assert.equal((revert as PromiseFulfilledResult<{ count: number }>).value.count, 0);
        assert.equal((await consumes(refId)).length, 1);
      } else {
        assert.equal(state.status, 'reverted');
        assert.equal(commit.status, 'rejected');
        assert.equal((await consumes(refId)).length, 0);
      }
    }
    checks.push(currentCheck);

    currentCheck = 'revert cannot undo committed charges';
    const committed = await billing.createHold(tenantId, 5, 'image_job', randomUUID());
    await billing.commitHold(committed.holdId);
    assert.equal((await billing.revertHold(committed.holdId)).count, 0);
    const reverted = await billing.createHold(tenantId, 5, 'image_job', randomUUID());
    await billing.revertHold(reverted.holdId);
    await assert.rejects(() => billing.commitHold(reverted.holdId));
    checks.push(currentCheck);

    currentCheck = 'different-hold concurrent commits keep ledger balances ordered';
    const independent = await Promise.all(Array.from({ length: 8 }, () => billing.createHold(tenantId, 5, 'image_job', randomUUID())));
    const independentBefore = await billing.getBalance(tenantId);
    await Promise.all(independent.map((hold) => billing.commitHold(hold.holdId)));
    assert.equal(await billing.getBalance(tenantId), independentBefore - 40);
    checks.push(currentCheck);

    currentCheck = 'empty-ledger concurrency and hold over-allocation';
    const emptyTenant = await prisma.tenant.create({ data: { name: `Billing empty-ledger verification ${randomUUID()}`, plan: 'enterprise' } });
    tenantIds.push(emptyTenant.id);
    await Promise.all(Array.from({ length: 10 }, () => billing.grantGift(emptyTenant.id, null, 10, randomUUID())));
    assert.equal(await billing.getBalance(emptyTenant.id), 100);
    const allocations = await Promise.allSettled(Array.from({ length: 5 }, () => billing.createHold(emptyTenant.id, 40, 'image_job', randomUUID())));
    assert.equal(allocations.filter((row) => row.status === 'fulfilled').length, 2);
    checks.push(currentCheck);

    currentCheck = 'expired reservations preserve uncertain and delivered image jobs';
    const expiredAt = new Date(Date.now() - 60_000);
    const fixtures: Array<{ id: string; shouldExpire: boolean; status: string }> = [];
    const imageHold = async (status: 'queued' | 'running' | 'done' | 'failed' | 'canceled', errorCode: string | null, providerTaskId: string | null, shouldExpire = false, options: { refOnly?: boolean; outputs?: boolean; submissionState?: string } = {}) => {
      const jobId = randomUUID();
      const hold = await prisma.creditHold.create({ data: { tenantId, amount: 10, refType: 'image_job', refId: jobId, status: 'held', expiresAt: expiredAt } });
      await prisma.imageJob.create({ data: { id: jobId, tenantId, userId, featureCode: 'v11_text_to_image', inputs: {}, status, errorCode, providerTaskId, submissionState: options.submissionState ?? 'not_submitted', creditHoldId: options.refOnly ? null : hold.id, outputAssetIds: options.outputs ? [randomUUID()] : [] } });
      fixtures.push({ id: hold.id, shouldExpire, status });
      return hold;
    };
    await imageHold('queued', null, null);
    await imageHold('running', null, 'accepted');
    const delivered = await imageHold('done', null, 'delivered');
    await imageHold('failed', 'IMAGE_SUBMISSION_UNKNOWN', null);
    await imageHold('failed', 'IMAGE_RECOVERY_REQUIRED', 'accepted');
    await imageHold('failed', 'BILLING_RECONCILIATION_REQUIRED', null);
    await imageHold('failed', null, null, false, { submissionState: 'unknown' });
    await imageHold('failed', null, null, false, { submissionState: 'submitting' });
    await imageHold('failed', null, null, false, { submissionState: 'delivered' });
    await imageHold('failed', 'PROVIDER_ERROR', 'accepted');
    await imageHold('failed', 'PROVIDER_TASK_FAILED', 'failed', false, { outputs: true });
    await imageHold('running', null, null, false, { refOnly: true });
    await imageHold('failed', 'PROVIDER_TASK_FAILED', 'failed', true);
    await imageHold('failed', 'PROVIDER_ERROR', null, true);
    await imageHold('canceled', null, null, true);
    const detached = await prisma.creditHold.create({ data: { tenantId, amount: 10, refType: 'other', refId: randomUUID(), status: 'held', expiresAt: expiredAt } });
    fixtures.push({ id: detached.id, shouldExpire: true, status: 'detached' });
    assert.equal(await billing.expireOldHolds(tenantId), 4);
    for (const fixture of fixtures) {
      assert.equal((await prisma.creditHold.findUniqueOrThrow({ where: { id: fixture.id } })).status, fixture.shouldExpire ? 'expired' : 'held', `Unexpected expiry for ${fixture.status}`);
    }
    checks.push(currentCheck);

    currentCheck = 'protected past-TTL holds still reserve available credits';
    const held = await prisma.creditHold.aggregate({ where: { tenantId, status: 'held' }, _sum: { amount: true } });
    const available = await billing.getBalance(tenantId) - (held._sum.amount ?? 0);
    await assert.rejects(() => billing.createHold(tenantId, available + 1, 'image_job', randomUUID()), /Insufficient credits/);
    checks.push(currentCheck);

    currentCheck = 'past-TTL delivered hold can settle without another generation';
    const deliveredBalance = await billing.getBalance(tenantId);
    await billing.commitHold(delivered.id);
    await billing.commitHold(delivered.id);
    assert.equal(await billing.getBalance(tenantId), deliveredBalance - 10);
    checks.push(currentCheck);

    currentCheck = 'sum(delta) equals every sequential ledger balance';
    for (const id of tenantIds) {
      const ledger = await prisma.creditLedgerEntry.findMany({ where: { tenantId: id }, orderBy: { id: 'asc' } });
      let sum = 0;
      for (const entry of ledger) { sum += entry.delta; assert.equal(entry.balanceAfter, sum); }
    }
    checks.push(currentCheck);
  } finally {
    try {
      // These exact IDs were returned by tenant.create in this invocation.
      // No undefined predicate and no operations on any pre-existing tenant.
      if (tenantIds.length) {
        const where = { tenantId: { in: tenantIds } };
        await prisma.imageJob.deleteMany({ where });
        await prisma.creditHold.deleteMany({ where });
        await prisma.creditLedgerEntry.deleteMany({ where });
        await prisma.creditUsageDaily.deleteMany({ where });
        await prisma.user.deleteMany({ where });
        await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      }
    } finally { await prisma.$disconnect(); }
  }
  process.stdout.write(JSON.stringify({ passed: checks.length, checks, providerCalls: 0, cleanup: 'completed' }, null, 2) + '\n');
}

main().catch((error) => { process.stderr.write(`Billing verification failed during: ${currentCheck} (${error?.code ?? error?.name ?? 'error'})\n`); process.exitCode = 1; });
