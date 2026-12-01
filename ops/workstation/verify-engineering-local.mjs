#!/usr/bin/env node
// Opt-in integration checks. Only uniquely named temporary queue rows and S3
// objects and tenant-scoped email fixtures are created; no model/mail provider
// calls, user accounts or migrations are involved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDoctorEnv } from '../doctor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (!args.includes('--run')) {
  console.log('Local-only queue/S3 verification. Use --run with configured local dependencies; optional --build=apps/api/build/infrastructure-smoke.');
  process.exit(0);
}
const env = await loadDoctorEnv(root);
Object.assign(process.env, env);
for (const name of ['DATABASE_URL', 'S3_ENDPOINT']) {
  const url = new URL(env[name]);
  assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'This harness only writes to explicitly local dependencies');
}
const require = createRequire(resolve(root, 'apps/api/package.json'));
require('reflect-metadata');
const { PrismaClient } = require('@prisma/client');
const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const build = resolve(root, args.find((arg) => arg.startsWith('--build='))?.slice(8) || 'apps/api/dist');
const { JobQueueService } = require(resolve(build, 'modules/queue/job-queue.service.js'));
const { StorageService } = require(resolve(build, 'modules/storage/storage.service.js'));
const { GatewayHttpService } = require(resolve(build, 'modules/model-gateway/gateway-http.service.js'));
const { CampaignService } = require(resolve(build, 'modules/email-campaign/campaign.service.js'));
const { RagService } = require(resolve(build, 'modules/rag/rag.service.js'));
const prisma = new PrismaClient();
const scope = `engineering-check-${randomUUID()}`;
const key = `engineering-check/${randomUUID()}.txt`;
const emailTenantId = randomUUID();
const emailCampaignIds = [randomUUID(), randomUUID()];
const knowledgeDocIds = [randomUUID(), randomUUID()];
const { S3_ACCESS_KEY: accessKeyId, S3_SECRET_KEY: secretAccessKey } = env;
const s3 = new S3Client({
  region: env.S3_REGION || 'us-east-1', endpoint: env.S3_ENDPOINT,
  forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
  credentials: { accessKeyId, secretAccessKey },
});
const checks = [];
let workers = [];
let objectAttempted = false;
let failure = false;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function eventually(fn, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() >= deadline) throw new Error('Local integration deadline exceeded');
    await pause(25);
  }
}
try {
  await prisma.$connect();
  const deliveries = new Map();
  let active = 0, maxActive = 0;
  const handler = async (_payload, job) => {
    deliveries.set(job.id, (deliveries.get(job.id) || 0) + 1);
    active++; maxActive = Math.max(maxActive, active);
    await pause(180);
    active--;
  };
  workers = [new JobQueueService(prisma), new JobQueueService(prisma)];
  for (const worker of workers) worker.registerWorker(scope, handler, { pollMs: 100, batchSize: 2 });
  await prisma.jobQueueItem.createMany({ data: Array.from({ length: 12 }, () => ({ queue: scope, payload: {}, maxAttempts: 3 })) });
  await eventually(async () => await prisma.jobQueueItem.count({ where: { queue: scope, status: 'done' } }) === 12);
  checks.push({ check: 'postgres-concurrent-claims-observed', jobs: deliveries.size, maxActive, duplicateDeliveries: [...deliveries.values()].filter(count => count !== 1).length });
  assert.equal(deliveries.size, 12);
  assert([...deliveries.values()].every((count) => count === 1));
  assert(maxActive <= 4, 'Two workers must respect their combined four-slot bound');
  checks.push({ check: 'postgres-concurrent-claims', passed: true, jobs: 12, maxActive });
  await Promise.all(workers.map((worker) => worker.onModuleDestroy()));
  workers = [];

  const queue = new JobQueueService(prisma);
  const capacityScope = `${scope}-capacity`;
  await prisma.jobQueueItem.createMany({ data: Array.from({ length: 100 }, () => ({ queue: capacityScope, payload: {} })) });
  const claims = await Promise.all(Array.from({ length: 5 }, () => queue.takeBatch(capacityScope, 2)));
  assert(claims.every(batch => batch.length === 2), 'Every claim must respect its two-slot capacity');
  assert.equal(new Set(claims.flat().map(job => String(job.id))).size, 10);
  assert.equal(await prisma.jobQueueItem.count({ where: { queue: capacityScope, status: 'running' } }), 10);
  checks.push({ check: 'postgres-bounded-candidate-set', passed: true, backlog: 100, concurrentClaims: 5, perClaim: 2 });
  await prisma.jobQueueItem.deleteMany({ where: { queue: capacityScope } });
  const row = await prisma.jobQueueItem.create({ data: { queue: scope, payload: {} } });
  const [claim] = await queue.takeBatch(scope, 1);
  assert.equal(claim.id, row.id);
  queue.handlers.set(scope, async () => {
    // Simulate reclaim plus a newer worker claim before this worker returns.
    await prisma.jobQueueItem.update({ where: { id: row.id }, data: { lockedBy: 'new-worker', attempts: 2 } });
  });
  await queue.run(scope, claim);
  const fenced = await prisma.jobQueueItem.findUnique({ where: { id: row.id } });
  assert.equal(fenced.status, 'running');
  assert.equal(fenced.lockedBy, 'new-worker');
  checks.push({ check: 'postgres-stale-worker-fence', passed: true });

  const dead = await prisma.jobQueueItem.create({ data: { queue: scope, payload: {}, status: 'dead' } });
  const replays = await Promise.all([queue.replay(dead.id), queue.replay(dead.id)]);
  assert.equal(replays.filter((result) => result.replayed).length, 1);
  checks.push({ check: 'postgres-atomic-replay', passed: true });

  // Replace ONLY this fixture's durable queue namespace. No background worker
  // can pick these email jobs or send an actual message.
  const campaignDb = failQueue => new Proxy(prisma, { get(target, prop) {
    if (prop === '$transaction') return (work, options) => target.$transaction(tx => work(new Proxy(tx, { get(db, name) {
      if (name === 'jobQueueItem') return { create: ({ data }) => {
        if (failQueue) throw new Error('fixture enqueue failure');
        return db.jobQueueItem.create({ data: { ...data, queue: scope } });
      } };
      return db[name];
    } })), options);
    return target[prop];
  } });
  const contacts = await Promise.all([0, 1].map(index => prisma.emailContact.create({ data: {
    tenantId: emailTenantId, email: `fixture-${index}@engineering.invalid`, tags: [], subscribed: true,
  } })));
  const segment = await prisma.emailSegment.create({ data: { tenantId: emailTenantId, name: scope } });
  await prisma.emailCampaign.createMany({ data: emailCampaignIds.map(id => ({ id, tenantId: emailTenantId, segmentId: segment.id, subject: 'Fixture only: never send', name: scope })) });
  let arrivals = 0, releaseLaunch;
  const launchGate = new Promise(resolveGate => { releaseLaunch = resolveGate; });
  const campaign = new CampaignService(campaignDb(false), {}, { resolveContacts: async () => {
    if (++arrivals === 2) releaseLaunch();
    await launchGate;
    return contacts;
  } });
  campaign.requireProvider = () => {}; // persistence-only test, no provider config
  const launches = await Promise.allSettled([campaign.launch(emailTenantId, emailCampaignIds[0]), campaign.launch(emailTenantId, emailCampaignIds[0])]);
  assert.equal(launches.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await prisma.emailSend.count({ where: { tenantId: emailTenantId, campaignId: emailCampaignIds[0] } }), 2);
  assert.equal(await prisma.jobQueueItem.count({ where: { queue: scope, payload: { path: ['campaignId'], equals: emailCampaignIds[0] } } }), 1);
  checks.push({ check: 'postgres-email-concurrent-launch', passed: true, recipients: 2 });

  const failingCampaign = new CampaignService(campaignDb(true), {}, { resolveContacts: async () => contacts });
  failingCampaign.requireProvider = () => {};
  await assert.rejects(() => failingCampaign.launch(emailTenantId, emailCampaignIds[1]));
  assert.equal((await prisma.emailCampaign.findUnique({ where: { id: emailCampaignIds[1] } })).status, 'draft');
  assert.equal(await prisma.emailSend.count({ where: { campaignId: emailCampaignIds[1], tenantId: emailTenantId } }), 0);
  checks.push({ check: 'postgres-email-enqueue-rollback', passed: true });

  const emailSends = await prisma.emailSend.findMany({ where: { campaignId: emailCampaignIds[0], tenantId: emailTenantId } });
  const delivered = [];
  campaign.deliver = async (_to, _subject, _html, _from, sendId) => { delivered.push(sendId); await pause(20); return true; };
  const emailPayload = { campaignId: emailCampaignIds[0], tenantId: emailTenantId, sendIds: emailSends.map(send => send.id) };
  await Promise.all([campaign.handleSendBatch(emailPayload), campaign.handleSendBatch(emailPayload)]);
  assert.equal(delivered.length, 2); assert.equal(new Set(delivered).size, 2);
  assert.equal((await prisma.emailCampaign.findUnique({ where: { id: emailCampaignIds[0] } })).status, 'sent');
  checks.push({ check: 'postgres-email-duplicate-batch-fence', passed: true, externalCalls: 0 });

  // Subscription changes must not erase already-observed delivery engagement.
  const engaged = emailSends[0];
  await campaign.trackOpen(engaged.trackingId);
  await campaign.trackClick(engaged.trackingId);
  await campaign.unsubscribe(engaged.trackingId);
  const unsubscribed = await prisma.emailContact.findUnique({ where: { id: engaged.contactId } });
  const historical = await prisma.emailCampaign.findUnique({ where: { id: emailCampaignIds[0] } });
  assert.equal(unsubscribed.subscribed, false);
  assert.equal((await prisma.emailSend.findUnique({ where: { id: engaged.id } })).status, 'unsubscribed');
  assert.equal(historical.sentCount, 2);
  assert.equal(historical.openCount, 1);
  assert.equal(historical.clickCount, 1);
  assert.equal(historical.unsubscribeCount, 1);
  checks.push({ check: 'postgres-email-unsubscribe-history', passed: true, externalCalls: 0 });

  let embeddingArrivals = 0, releaseEmbedding;
  const embeddingGate = new Promise(resolveGate => { releaseEmbedding = resolveGate; });
  const embedding = { dimensions: 2, embedBatch: async texts => {
    if (++embeddingArrivals === 2) releaseEmbedding();
    await embeddingGate;
    return texts.map(() => [0.8, 0.6]);
  } };
  const knowledgeInput = { docId: knowledgeDocIds[0], tenantId: emailTenantId, title: scope,
    text: 'Scoped source material for actual PostgreSQL concurrency verification. '.repeat(20), source: 'pasted' };
  const knowledge = new RagService(prisma, embedding);
  const indexed = await Promise.all([knowledge.ingest(knowledgeInput), knowledge.ingest(knowledgeInput)]);
  assert.equal(indexed[0].docId, indexed[1].docId);
  assert.equal(indexed[0].chunkCount, indexed[1].chunkCount);
  assert.equal(await prisma.knowledgeChunk.count({ where: { docId: knowledgeDocIds[0], tenantId: emailTenantId } }), indexed[0].chunkCount);
  const chunksBefore = await prisma.knowledgeChunk.count({ where: { docId: knowledgeDocIds[0] } });
  assert.equal((await knowledge.ingest(knowledgeInput)).chunkCount, chunksBefore);
  assert.equal(embeddingArrivals, 2, 'Ready document retry must not embed again');
  checks.push({ check: 'postgres-knowledge-concurrent-publication', passed: true, chunks: chunksBefore });

  let failEmbedding = true;
  const retryKnowledge = new RagService(prisma, { dimensions: 2, embedBatch: async texts => {
    if (failEmbedding) { failEmbedding = false; throw new Error('fixture embedding failure'); }
    return texts.map(() => [0.8, 0.6]);
  } });
  const retryInput = { ...knowledgeInput, docId: knowledgeDocIds[1] };
  await assert.rejects(() => retryKnowledge.ingest(retryInput));
  assert.equal((await prisma.knowledgeDoc.findFirst({ where: { id: retryInput.docId, tenantId: emailTenantId } })).status, 'failed');
  await retryKnowledge.ingest(retryInput);
  assert.equal((await prisma.knowledgeDoc.findFirst({ where: { id: retryInput.docId, tenantId: emailTenantId } })).status, 'ready');
  checks.push({ check: 'postgres-knowledge-failed-retry', passed: true, externalCalls: 0 });

  const storage = new StorageService(new GatewayHttpService());
  const bytes = Buffer.from('Engineering integration check.');
  const signed = await storage.createUploadUrl({ key, mimeType: 'text/plain', contentLength: bytes.length });
  const url = new URL(signed.uploadUrl);
  assert(url.searchParams.get('X-Amz-SignedHeaders').includes('content-length'));
  assert(url.searchParams.get('X-Amz-SignedHeaders').includes('content-type'));
  objectAttempted = true;
  const uploaded = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: bytes, signal: AbortSignal.timeout(5_000) });
  await uploaded.body?.cancel();
  assert(uploaded.ok, 'Signed upload must accept matching bytes and MIME');
  const head = await storage.headObject(key);
  assert.equal(head.size, bytes.length);
  assert.equal(head.contentType, 'text/plain');
  const wrongMime = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'content-type': 'text/html' }, body: bytes, signal: AbortSignal.timeout(5_000) });
  await wrongMime.body?.cancel();
  assert.equal(wrongMime.status, 403, 'Storage must enforce the signed MIME');
  const wrongLength = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: Buffer.from('short'), signal: AbortSignal.timeout(5_000) });
  await wrongLength.body?.cancel();
  assert.equal(wrongLength.status, 403, 'Storage must enforce the signed byte count');
  checks.push({ check: 's3-signed-upload-boundaries', passed: true, bytes: bytes.length });
  const read = await storage.readObject(key, { maxBytes: bytes.length, signal: AbortSignal.timeout(5_000) });
  assert.deepEqual(read.body, bytes); assert.equal(read.contentType, 'text/plain');
  await assert.rejects(() => storage.readObject(key, { maxBytes: bytes.length - 1, signal: AbortSignal.timeout(5_000) }));
  checks.push({ check: 's3-sdk-bounded-object-read', passed: true });
} catch (error) {
  failure = true;
  checks.push({ check: 'integration', passed: false, error: error?.name || 'Error' });
  // Deliberately omit URLs, request objects, database diagnostics and signatures.
} finally {
  await Promise.allSettled(workers.map((worker) => worker.onModuleDestroy()));
  try {
    await prisma.knowledgeChunk.deleteMany({ where: { tenantId: emailTenantId, docId: { in: knowledgeDocIds } } });
    await prisma.knowledgeDoc.deleteMany({ where: { tenantId: emailTenantId, id: { in: knowledgeDocIds } } });
    await prisma.emailSend.deleteMany({ where: { tenantId: emailTenantId, campaignId: { in: emailCampaignIds } } });
    await prisma.emailCampaign.deleteMany({ where: { tenantId: emailTenantId, id: { in: emailCampaignIds } } });
    await prisma.emailContact.deleteMany({ where: { tenantId: emailTenantId, email: { endsWith: '@engineering.invalid' } } });
    await prisma.emailSegment.deleteMany({ where: { tenantId: emailTenantId, name: scope } });
  } catch { failure = true; checks.push({ check: 'temporary-email-cleanup', passed: false }); }
  try { await prisma.jobQueueItem.deleteMany({ where: { queue: { in: [scope, `${scope}-capacity`] } } }); }
  catch { failure = true; checks.push({ check: 'temporary-queue-cleanup', passed: false }); }
  if (objectAttempted) {
    try { await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }), { abortSignal: AbortSignal.timeout(5_000) }); }
    catch { failure = true; checks.push({ check: 'temporary-object-cleanup', passed: false }); }
  }
  s3.destroy();
  await prisma.$disconnect();
}
console.log(JSON.stringify({ passed: !failure, checks }, null, 2));
process.exitCode = failure ? 1 : 0;
