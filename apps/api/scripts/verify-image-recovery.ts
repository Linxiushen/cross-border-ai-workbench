/** Local PostgreSQL verification. Uses injected fake provider/storage/billing;
 * never contacts a model, image provider, object store or other paid service. */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/common/prisma.service';
import { ImageJobQueue } from '../src/modules/image/image-job.queue';
import { ImageExecutor } from '../src/modules/image/image.worker';
import { ImageService } from '../src/modules/image/image.service';
import type { GenerateRequest, GenerateResult } from '../src/modules/image/providers/image-provider.interface';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('Verification requires an explicitly configured local PostgreSQL database');
  const prisma = new PrismaService();
  const tenantId = randomUUID(), userId = randomUUID();
  let tenantCreated = false;
  const checks: string[] = [];
  const chargeCounts = new Map<string, number>();
  const storageKeys: string[] = [];
  const provider = {
    name: 'linkfox', capabilities: { features: ['v03_compose_scene' as const], maxConcurrency: 2 },
    estimateSeconds: () => 1, validateRequest: async () => {},
    generate: async (_request: GenerateRequest): Promise<GenerateResult> => { throw new Error('Fake provider implementation required'); },
  };
  const queue = new ImageJobQueue(prisma, provider);
  const billing = {
    getPricing: async () => 10,
    commitHold: async (id: string) => {
      assert.equal((await prisma.creditHold.updateMany({ where: { id, tenantId, status: 'held' }, data: { status: 'committed' } })).count, 1);
      chargeCounts.set(id, (chargeCounts.get(id) ?? 0) + 1);
    },
    revertHold: async (id: string) => { await prisma.creditHold.updateMany({ where: { id, tenantId, status: 'held' }, data: { status: 'reverted' } }); },
  };
  const storage = { mirrorFromUrl: async ({ key }: { key: string }) => {
    storageKeys.push(key);
    return { publicUrl: `https://verification.invalid/${key}`, s3Uri: `s3://verification/${key}`, mimeType: 'image/png', size: 20 };
  } };
  const projects = { attachGeneratedAssets: async () => {} };
  const worker = new ImageExecutor(prisma, billing as any, storage as any, provider, projects as any, queue);
  const output = (label: string): GenerateResult => ({ outputs: [0, 1].map((i) => ({ url: `https://verification.invalid/${label}/${i}.png`, width: 10, height: 10, mimeType: 'image/png' })), modelInfo: { provider: 'linkfox', model: 'fake-verification-only' } });

  async function seed(overrides: Record<string, unknown> = {}, holdStatus: 'held' | 'committed' = 'held') {
    const id = randomUUID();
    const hold = await prisma.creditHold.create({ data: { tenantId, amount: 20, refType: 'image_job', refId: id, status: holdStatus, expiresAt: new Date(Date.now() + 15 * 60_000) } });
    return prisma.imageJob.create({ data: { id, tenantId, userId, featureCode: 'v03_compose_scene', inputs: { count: 2 }, providerName: 'linkfox', creditHoldId: hold.id, submissionState: 'not_submitted', outputAssetIds: [], ...overrides } });
  }
  async function pauseOwn() {
    await prisma.imageJob.updateMany({ where: { tenantId, status: { in: ['queued', 'running'] } }, data: { status: 'failed', leaseToken: null, leaseUntil: null } });
  }
  async function claimOwned() {
    const lease = await queue.claimNext();
    assert.ok(lease);
    assert.equal((await prisma.imageJob.findUniqueOrThrow({ where: { id: lease.id } })).tenantId, tenantId);
    return lease;
  }
  try {
    // The scheduler scans globally. Run against the stopped local API so this
    // verifier can never claim somebody else's live generation.
    assert.equal(await prisma.imageJob.count({ where: { status: { in: ['queued', 'running'] } } }), 0, 'Stop the local API and resolve existing active image jobs before verification');
    await prisma.tenant.create({ data: { id: tenantId, name: `Image recovery verification ${tenantId}` } });
    tenantCreated = true;
    await prisma.user.create({ data: { id: userId, tenantId, email: `${userId}@image-verification.invalid` } });

    await Promise.all([seed(), seed(), seed(), seed()]);
    const contenders = await Promise.allSettled(Array.from({ length: 8 }, () => queue.claimNext()));
    for (const contender of contenders) if (contender.status === 'rejected') throw contender.reason;
    const claims = contenders.filter((item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof queue.claimNext>>> => item.status === 'fulfilled').map((item) => item.value).filter((item) => item !== null);
    assert.ok(claims.length <= 2);
    // Busy replicas yield rather than hold a transaction waiting for the
    // dispatch lock. A subsequent poll fills the second available slot.
    while (claims.length < 2) claims.push(await claimOwned());
    assert.equal(claims.length, 2);
    assert.equal(new Set(claims.map((item) => item.id)).size, 2);
    assert.equal(await prisma.imageJob.count({ where: { tenantId, status: 'running' } }), 2);
    checks.push('8 concurrent claimers share a cluster-wide cap of 2');

    await prisma.imageJob.update({ where: { id: claims[0].id }, data: { leaseUntil: new Date(Date.now() - 1_000), submissionState: 'not_submitted', priority: 100 } });
    await prisma.imageJob.update({ where: { id: claims[1].id }, data: { leaseUntil: new Date(Date.now() - 1_000), submissionState: 'submitting' } });
    const recovered = await claimOwned();
    assert.equal(recovered.id, claims[0].id);
    assert.notEqual(recovered.token, claims[0].token);
    assert.equal(await queue.renew(claims[0]), false);
    const uncertain = await prisma.imageJob.findUniqueOrThrow({ where: { id: claims[1].id } });
    assert.equal(uncertain.status, 'failed');
    assert.equal(uncertain.errorCode, 'IMAGE_SUBMISSION_UNKNOWN');
    assert.equal((await prisma.creditHold.findUniqueOrThrow({ where: { id: uncertain.creditHoldId! } })).status, 'held');
    checks.push('restart safely reclaims unsubmitted work and quarantines uncertain paid POSTs without refund');
    await pauseOwn();

    const accepted = await seed({ status: 'running', leaseUntil: new Date(Date.now() - 1_000), submissionState: 'accepted', providerTaskId: '123456' });
    let queries = 0;
    provider.generate = async (request) => { assert.equal(request.providerTaskId, '123456'); queries++; return output('accepted'); };
    const acceptedLease = await claimOwned();
    assert.equal(acceptedLease.id, accepted.id);
    await worker.execute(accepted.id, acceptedLease);
    await worker.execute(accepted.id, acceptedLease);
    const delivered = await prisma.imageJob.findUniqueOrThrow({ where: { id: accepted.id } });
    assert.equal(delivered.status, 'done');
    assert.equal(delivered.outputAssetIds.length, 2);
    assert.equal(delivered.leaseToken, null);
    assert.equal(queries, 1);
    assert.equal(chargeCounts.get(accepted.creditHoldId!), 1);
    assert.equal(await prisma.asset.count({ where: { sourceJobId: accepted.id } }), 2);
    checks.push('accepted LinkFox recovery queries the original ID, delivers once and settles once');

    const stale = await seed();
    const oldLease = await claimOwned();
    let releaseOld!: (result: GenerateResult) => void;
    let markSubmitted!: () => void;
    const submitted = new Promise<void>((resolve) => { markSubmitted = resolve; });
    let submissions = 0;
    provider.generate = async (request) => {
      if (request.providerTaskId) { assert.equal(request.providerTaskId, '654321'); return output('new-lease'); }
      submissions++;
      await request.onSubmitted!('654321', 'linkfox');
      markSubmitted();
      return new Promise<GenerateResult>((resolve) => { releaseOld = resolve; });
    };
    const oldExecution = worker.execute(stale.id, oldLease);
    await submitted;
    await prisma.imageJob.update({ where: { id: stale.id }, data: { leaseUntil: new Date(Date.now() - 1_000) } });
    const newLease = await claimOwned();
    assert.equal(newLease.id, stale.id);
    await worker.execute(stale.id, newLease);
    releaseOld(output('old-lease'));
    await oldExecution;
    assert.equal(submissions, 1);
    assert.equal(chargeCounts.get(stale.creditHoldId!), 1);
    const staleAssets = await prisma.asset.findMany({ where: { sourceJobId: stale.id } });
    assert.equal(staleAssets.length, 2);
    assert.ok(staleAssets.every((asset) => asset.storageUrl.includes(newLease.token)));
    assert.ok(storageKeys.some((key) => key.includes(oldLease.token)));
    assert.ok(storageKeys.some((key) => key.includes(newLease.token)));
    checks.push('expired worker cannot insert assets, change done, bill again or overwrite new-lease objects');

    const rollback = await seed({ submissionState: 'accepted', providerTaskId: '777' });
    const rollbackLease = await claimOwned();
    provider.generate = async (request) => { assert.equal(request.providerTaskId, '777'); return output('rollback'); };
    let insideTransactionAssets = 0;
    const failingDb = {
      imageJob: prisma.imageJob, creditHold: prisma.creditHold,
      $transaction: async (callback: (tx: any) => Promise<unknown>) => prisma.$transaction(async (tx) => callback({
        asset: tx.asset,
        imageJob: { updateMany: async (args: any) => {
          if (args.data.status === 'done') {
            insideTransactionAssets = await tx.asset.count({ where: { sourceJobId: rollback.id } });
            throw new Error('Injected failure before atomic done commit');
          }
          return tx.imageJob.updateMany(args);
        } },
      })),
    };
    await new ImageExecutor(failingDb as any, billing as any, storage as any, provider, projects as any, queue).execute(rollback.id, rollbackLease);
    assert.equal(insideTransactionAssets, 2);
    assert.equal(await prisma.asset.count({ where: { sourceJobId: rollback.id } }), 0);
    assert.equal((await prisma.imageJob.findUniqueOrThrow({ where: { id: rollback.id } })).errorCode, 'IMAGE_RECOVERY_REQUIRED');
    assert.equal((await prisma.creditHold.findUniqueOrThrow({ where: { id: rollback.creditHoldId! } })).status, 'held');
    checks.push('asset inserts and done roll back together; accepted-task failures never refund');

    const service = new ImageService(prisma, billing as any, { wake() {} } as any, provider, projects as any);
    await service.reconcile(tenantId, userId, rollback.id);
    const retryLease = await claimOwned();
    await worker.execute(rollback.id, retryLease);
    assert.equal(await prisma.asset.count({ where: { sourceJobId: rollback.id } }), 2);
    assert.equal(chargeCounts.get(rollback.creditHoldId!), 1);
    const visible = await service.getJob(tenantId, rollback.id, userId);
    assert.equal('leaseToken' in visible, false);
    assert.equal('workerId' in visible, false);
    checks.push('manual reconciliation reuses held original task, creates no duplicate assets and hides internal lease identity');

    const previouslyPaid = await seed({}, 'committed');
    assert.equal(await queue.claimNext(), null);
    assert.equal((await prisma.imageJob.findUniqueOrThrow({ where: { id: previouslyPaid.id } })).status, 'queued');
    await pauseOwn();
    await seed({ submissionState: 'unknown' });
    assert.equal(await queue.claimNext(), null);
    assert.equal(await prisma.imageJob.count({ where: { tenantId, status: 'queued' } }), 0);
    checks.push('a committed hold cannot purchase a fresh submission, and legacy unknown queued work never runs');

    const pendingAssetId = randomUUID();
    const interruptedDelivery = await seed({ status: 'done', submissionState: 'delivered', errorCode: 'IMAGE_DELIVERY_PENDING', finishedAt: new Date(Date.now() - 6 * 60_000), outputAssetIds: [pendingAssetId] });
    await prisma.asset.create({ data: { id: pendingAssetId, tenantId, userId, kind: 'generated', mimeType: 'image/png', width: 10, height: 10, sourceJobId: interruptedDelivery.id, storageUrl: 's3://verification/pending.png', moderationStatus: 'passed' } });
    const freshPending = await seed({ status: 'done', submissionState: 'delivered', errorCode: 'IMAGE_DELIVERY_PENDING', finishedAt: new Date() });
    assert.equal(await queue.claimNext(), null);
    const interrupted = await prisma.imageJob.findUniqueOrThrow({ where: { id: interruptedDelivery.id } });
    assert.equal(interrupted.status, 'done');
    assert.equal(interrupted.errorCode, 'DELIVERY_RECONCILIATION_REQUIRED');
    assert.deepEqual(interrupted.outputAssetIds, [pendingAssetId]);
    assert.equal((await prisma.creditHold.findUniqueOrThrow({ where: { id: interrupted.creditHoldId! } })).status, 'held');
    assert.equal(await prisma.asset.count({ where: { sourceJobId: interrupted.id } }), 1);
    assert.equal((await prisma.imageJob.findUniqueOrThrow({ where: { id: freshPending.id } })).errorCode, 'IMAGE_DELIVERY_PENDING');
    checks.push('crashed post-delivery work becomes attention after 5 minutes, keeps outputs/hold, and never regenerates; fresh postprocessing remains active');

    console.log(JSON.stringify({ passed: checks.length, checks, paidProviderCalls: 0, externalStorageCalls: 0 }, null, 2));
  } finally {
    if (tenantCreated) {
      await prisma.asset.deleteMany({ where: { tenantId } });
      await prisma.imageJob.deleteMany({ where: { tenantId } });
      await prisma.creditHold.deleteMany({ where: { tenantId } });
      await prisma.user.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { id: tenantId } });
    }
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
