/** Local PostgreSQL lifecycle check. Creates an isolated temporary tenant and
 * removes only its own rows. Never calls a model, provider or external API. */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/common/prisma.service';
import { WorkstationProjectsService } from '../src/modules/workstation-projects/workstation-projects.service';
import { AgentRunHandle, AgentRunLeaseService } from '../src/modules/agent/runtime/agent-run-lease.service';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('This verification is restricted to an explicitly configured local PostgreSQL database');
  const prisma = new PrismaService();
  const service = new WorkstationProjectsService(prisma);
  const runs = new AgentRunLeaseService(prisma);
  let executionLease: AgentRunHandle | undefined;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const conversationId = randomUUID();
  let tenantCreated = false;
  const checks: string[] = [];
  try {
    await prisma.tenant.create({ data: { id: tenantId, name: `Workstation verification ${tenantId}` } });
    tenantCreated = true;
    await prisma.user.createMany({ data: [userId, otherUserId].map((id) => ({ id, tenantId, email: `${id}@workstation-verification.invalid` })) });
    await prisma.conversation.create({ data: { id: conversationId, tenantId, userId, title: 'Isolated delivery verification' } });
    executionLease = await runs.acquire({ tenantId, userId, conversationId });
    const project = await service.createProject(tenantId, userId, { name: 'Verification project', sku: 'TEST-ONLY', facts: 'Isolated test data. No commercial claim.' });
    await assert.rejects(() => service.getProject(tenantId, otherUserId, project.id));
    checks.push('owner isolation');

    const writes = await Promise.allSettled([
      service.updateProject(tenantId, userId, project.id, { expectedVersion: 1, brand: 'A' }),
      service.updateProject(tenantId, userId, project.id, { expectedVersion: 1, brand: 'B' }),
    ]);
    assert.equal(writes.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal((await service.getProject(tenantId, userId, project.id)).version, 2);
    checks.push('concurrent project CAS');

    const task = await service.createTask(tenantId, userId, project.id, { title: 'Verification task', goal: 'Verify lifecycle only', mode: 'plan', templateKey: 'custom' });
    await assert.rejects(() => service.startExecution(tenantId, userId, task.id, conversationId, executionLease!.agentRunId));
    await service.confirmPlan(tenantId, userId, task.id, task.version);
    const starts = await Promise.allSettled([service.startExecution(tenantId, userId, task.id, conversationId, executionLease.agentRunId), service.startExecution(tenantId, userId, task.id, conversationId, executionLease.agentRunId)]);
    const winner = starts.filter((result) => result.status === 'fulfilled');
    assert.equal(winner.length, 1);
    const execution = (winner[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof service.startExecution>>>).value;
    checks.push('confirmation gate and concurrent run exclusion');

    const message = await prisma.message.create({ data: { conversationId, role: 'assistant', content: { text: 'Verified test artifact; no model called' } } });
    await service.finishExecution(execution, { status: 'review', text: 'Verified test artifact; no model called', sourceMessageId: message.id });
    await runs.finish(executionLease, 'succeeded');
    let result = await service.getTask(tenantId, userId, task.id);
    assert.equal(result.status, 'review');
    const original = result.artifacts[0];
    await service.reviewArtifact(tenantId, userId, task.id, original.id, { expectedVersion: result.version, decision: 'approved' });
    result = await service.getTask(tenantId, userId, task.id);
    assert.equal(result.status, 'completed');
    await assert.rejects(() => service.startExecution(tenantId, userId, task.id, conversationId));
    checks.push('persisted provenance and explicit acceptance');

    const revision = await service.createArtifact(tenantId, userId, task.id, { expectedVersion: result.version, artifactKey: original.artifactKey, baseVersion: original.version, title: 'Test revision', kind: 'markdown', content: 'A second immutable version' });
    result = await service.getTask(tenantId, userId, task.id);
    assert.equal(result.status, 'review');
    assert.equal(result.artifacts.find((row) => row.id === original.id)?.reviewStatus, 'approved');
    assert.equal(revision.reviewStatus, 'pending');
    await assert.rejects(() => service.reviewArtifact(tenantId, userId, task.id, original.id, { expectedVersion: result.version, decision: 'approved' }));
    checks.push('immutable revisions and stale review rejection');

    await service.createArtifact(tenantId, userId, task.id, { expectedVersion: result.version, title: 'Canvas snapshot', kind: 'canvas', content: { nodes: [{ type: 'text', text: 'Persisted in PostgreSQL' }], viewport: { x: 1, y: 2, zoom: 1 } } });
    result = await service.getTask(tenantId, userId, task.id);
    assert.equal(result.artifacts.filter((row) => row.kind === 'canvas').length, 1);
    const exported = JSON.parse((await service.exportTask(tenantId, userId, task.id, 'json')).content);
    assert.equal(exported.artifacts.length, 3);
    assert.equal('runToken' in exported, false);
    checks.push('cross-session canvas persistence and safe export');

    executionLease = await runs.acquire({ tenantId, userId, conversationId });
    const resumed = await service.startExecution(tenantId, userId, task.id, conversationId, executionLease.agentRunId);
    await service.finishExecution(resumed, { status: 'canceled' });
    await runs.finish(executionLease, 'canceled');
    result = await service.getTask(tenantId, userId, task.id);
    assert.equal(result.status, 'canceled');
    await service.confirmPlan(tenantId, userId, task.id, result.version);
    executionLease = await runs.acquire({ tenantId, userId, conversationId });
    const newer = await service.startExecution(tenantId, userId, task.id, conversationId, executionLease.agentRunId);
    await service.finishExecution(resumed, { status: 'failed', error: 'Stale completion' });
    assert.equal((await service.getTask(tenantId, userId, task.id)).status, 'running');
    await service.finishExecution(newer, { status: 'failed', error: 'Intentional verification failure' });
    await runs.finish(executionLease, 'failed');
    assert.equal((await service.getTask(tenantId, userId, task.id)).status, 'failed');
    checks.push('cancel/retry recovery and old-run fencing');

    const imageTask = await service.createTask(tenantId, userId, project.id, { title: 'Isolated image delivery check', goal: 'Verify persisted image state without provider calls', mode: 'execute', templateKey: 'custom' });
    const imageJob = await prisma.imageJob.create({ data: { tenantId, userId, featureCode: 'v03_compose_scene', status: 'done', providerName: 'linkfox', inputs: { _workstationTaskId: imageTask.id }, outputAssetIds: [] } });
    const image = await prisma.asset.create({ data: { tenantId, userId, kind: 'generated', mimeType: 'image/png', sourceJobId: imageJob.id, moderationStatus: 'passed', storageUrl: 'https://verification.invalid/temporary.png', cdnUrl: 'https://verification.invalid/temporary.png', metadata: { temporarySource: true, storageStatus: 'external_only' } } });
    await prisma.imageJob.update({ where: { id: imageJob.id }, data: { outputAssetIds: [image.id] } });
    const attachment = { tenantId, userId, taskId: imageTask.id, sourceJobId: imageJob.id, assetIds: [image.id] };
    await service.attachGeneratedAssets(attachment);
    let imageDetail = await service.getTask(tenantId, userId, imageTask.id);
    await service.attachGeneratedAssets(attachment);
    assert.equal((await service.getTask(tenantId, userId, imageTask.id)).version, imageDetail.version);
    await assert.rejects(() => service.reviewArtifact(tenantId, userId, imageTask.id, imageDetail.artifacts[0].id, { expectedVersion: imageDetail.version, decision: 'approved' }), /尚未永久归档/);
    const activity = await service.getTaskActivity(tenantId, userId, imageTask.id);
    assert.equal(activity.imageJobs[0].outputCount, 1);
    assert.equal(activity.imageJobs[0].archivedCount, 0);
    assert.equal(JSON.stringify(activity).includes('https://verification.invalid'), false);
    await assert.rejects(() => service.getTaskActivity(tenantId, otherUserId, imageTask.id));
    checks.push('lightweight owned activity and temporary-image approval gate');
    await prisma.asset.update({ where: { id: image.id }, data: { storageUrl: 's3://verification-only/generated.png', metadata: { temporarySource: false, storageStatus: 'mirrored' } } });
    await service.reviewArtifact(tenantId, userId, imageTask.id, imageDetail.artifacts[0].id, { expectedVersion: imageDetail.version, decision: 'approved' });
    imageDetail = await service.getTask(tenantId, userId, imageTask.id);
    await service.attachGeneratedAssets(attachment);
    assert.equal((await service.getTask(tenantId, userId, imageTask.id)).version, imageDetail.version);
    assert.equal(imageDetail.status, 'completed');
    checks.push('idempotent attachment preserves approved task and version');
    const oldActive = await prisma.imageJob.create({ data: { tenantId, userId, featureCode: 'v03_compose_scene', status: 'queued', inputs: { _workstationTaskId: imageTask.id }, queuedAt: new Date('2000-01-01'), outputAssetIds: [] } });
    await prisma.imageJob.createMany({ data: Array.from({ length: 20 }, () => ({ tenantId, userId, featureCode: 'v03_compose_scene', status: 'done' as const, inputs: { _workstationTaskId: imageTask.id }, outputAssetIds: [] })) });
    const bounded = await service.getTaskActivity(tenantId, userId, imageTask.id);
    assert.equal(bounded.imageJobs.length, 20);
    assert.equal(bounded.hasMoreImageJobs, true);
    assert.equal(bounded.hasActiveImages, true);
    assert.equal(bounded.imageJobs.some((job) => job.id === oldActive.id), false);
    checks.push('older active jobs are detected beyond the bounded recent page');
    const raceTask = await service.createTask(tenantId, userId, project.id, { title: 'Acceptance race verification', goal: 'Serialize commissioning and final approval', mode: 'execute', templateKey: 'custom' });
    const raceArtifact = await service.createArtifact(tenantId, userId, raceTask.id, { expectedVersion: raceTask.version, title: 'Isolated copy', kind: 'markdown', content: 'No model was called.' });
    const beforeRace = await service.getTask(tenantId, userId, raceTask.id);
    const commissioned = await Promise.allSettled([
      service.createTaskImageJob(tenantId, userId, raceTask.id, { tenantId, userId, featureCode: 'v03_compose_scene', status: 'queued', inputs: {}, outputAssetIds: [] }),
      service.reviewArtifact(tenantId, userId, raceTask.id, raceArtifact.id, { expectedVersion: beforeRace.version, decision: 'approved' }),
    ]);
    assert.equal(commissioned.filter((result) => result.status === 'fulfilled').length, 1);
    const afterRace = await service.getTask(tenantId, userId, raceTask.id);
    const activeAfterRace = await prisma.imageJob.count({ where: { tenantId, userId, inputs: { path: ['_workstationTaskId'], equals: raceTask.id }, status: { in: ['queued', 'running'] } } });
    assert.equal(afterRace.status === 'completed' && activeAfterRace > 0, false);
    checks.push('new image commissioning and final approval share one task fence');
    process.stdout.write(JSON.stringify({ passed: checks.length, checks, providerCalls: 0, cleanup: 'completed after verification' }, null, 2) + '\n');
  } finally {
    if (executionLease) await runs.finish(executionLease, 'failed').catch(() => {});
    runs.onModuleDestroy();
    if (tenantCreated) {
      // Every predicate uses this invocation's fresh tenant/conversation IDs.
      await prisma.workstationProject.deleteMany({ where: { tenantId } });
      await prisma.asset.deleteMany({ where: { tenantId } });
      await prisma.imageJob.deleteMany({ where: { tenantId } });
      await prisma.message.deleteMany({ where: { conversationId } });
      await prisma.conversation.deleteMany({ where: { id: conversationId, tenantId } });
      await prisma.user.deleteMany({ where: { tenantId, id: { in: [userId, otherUserId] } } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    }
    await prisma.$disconnect();
  }
}
main().catch((error) => { process.stderr.write(`Workstation verification failed: ${error?.message ?? 'unknown error'}\n`); process.exitCode = 1; });
