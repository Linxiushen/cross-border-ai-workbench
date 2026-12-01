import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '../../../common/prisma.service';
import { AgentRunHandle, AgentRunLeaseService, agentRunDatabaseNow, assertLiveAgentRun } from './agent-run-lease.service';
import { ApprovalService } from './approval.service';
import { ScratchpadService } from './scratchpad.service';

describe('Agent run fail-closed guards', () => {
  it('refuses authorization without a run ID before querying storage', async () => {
    const db = { $queryRaw: vi.fn() };
    await expect(assertLiveAgentRun(db as any, { agentRunId: '', tenantId: 't', userId: 'u', conversationId: 'c' })).rejects.toThrow('agent_run_not_active');
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
  it('requires a real database clock instead of falling back to the process clock', async () => {
    await expect(agentRunDatabaseNow({ $queryRaw: async () => [] } as any)).rejects.toThrow('agent_run_clock_unavailable');
  });
  it('does not run a fenced callback when the database is unavailable', async () => {
    const operation = vi.fn();
    const service = new AgentRunLeaseService({ $transaction: async () => { throw new Error('unavailable'); } } as any);
    await expect(service.withFence({} as any, operation)).rejects.toThrow('unavailable');
    expect(operation).not.toHaveBeenCalled();
  });
});

// Opt in with AGENT_RUN_DATABASE_TESTS=true and a local DATABASE_URL. The entire
// Prisma schema is created in a new, random PostgreSQL namespace; public data
// and running workers are never read or claimed by this suite.
describe.skipIf(process.env.AGENT_RUN_DATABASE_TESTS !== 'true')('Agent run PostgreSQL concurrency', () => {
  const schema = `agent_run_test_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaService;
  let first: AgentRunLeaseService;
  let second: AgentRunLeaseService;
  let isolatedUrl: string;
  const tenantId = randomUUID(), userId = randomUUID();
  let legacy: { taskId: string; approvalId: string; messageId: string; artifactId: string };
  let created = false;

  beforeAll(async () => {
    const raw = process.env.DATABASE_URL;
    if (!raw || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(raw).hostname)) throw new Error('Database verification requires local PostgreSQL');
    if (!/^agent_run_test_[a-f0-9]{32}$/.test(schema)) throw new Error('Invalid isolated test namespace');
    const url = new URL(raw);
    admin = new PrismaClient({ datasources: { db: { url: raw } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    isolatedUrl = url.toString();
    const push = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 120_000,
    });
    if (push.status !== 0) throw new Error(`Isolated verification schema could not be initialized (${push.error?.message ?? `exit ${push.status}`})`);
    prisma = new PrismaService({ datasources: { db: { url: url.toString() } } });
    await prisma.tenant.create({ data: { id: tenantId, name: 'Isolated agent lease verification' } });
    await prisma.user.create({ data: { id: userId, tenantId, email: `${userId}@verification.invalid` } });
    const conversation = await prisma.conversation.create({ data: { tenantId, userId } });
    const project = await prisma.workstationProject.create({ data: { tenantId, userId, name: 'Legacy migration verification' } });
    const task = await prisma.workstationTask.create({ data: { tenantId, userId, projectId: project.id, title: 'Legacy execution', goal: 'Migration only', templateKey: 'custom', mode: 'plan', plan: 'Test', status: 'running', conversationId: conversation.id, runToken: randomUUID() } });
    const message = await prisma.message.create({ data: { conversationId: conversation.id, role: 'assistant', content: { text: 'Existing result remains intact' } } });
    const artifact = await prisma.workstationArtifact.create({ data: { taskId: task.id, artifactKey: randomUUID(), version: 1, title: 'Existing result', kind: 'markdown', content: 'Existing result remains intact', sourceType: 'agent', sourceMessageId: message.id } });
    const approval = await prisma.toolApprovalRequest.create({ data: { tenantId, userId, conversationId: conversation.id, toolName: 'legacy_verification', toolUseId: randomUUID(), input: {}, expiresAt: new Date(Date.now() + 300_000) } });
    legacy = { taskId: task.id, approvalId: approval.id, messageId: message.id, artifactId: artifact.id };
    // Reconstruct the preceding schema inside this disposable namespace and
    // apply the actual shipped SQL, rather than testing db-push output only.
    await prisma.$executeRawUnsafe('ALTER TABLE "conversations" DROP COLUMN "active_run_id", DROP COLUMN "active_run_lease_until"');
    await prisma.$executeRawUnsafe('DROP TABLE "agent_run_leases"');
    await prisma.$executeRawUnsafe('ALTER TABLE "workstation_tasks" DROP COLUMN "agent_run_id"');
    await prisma.$executeRawUnsafe('ALTER TABLE "tool_approval_requests" DROP COLUMN "agent_run_id"');
    const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'execute', '--schema', 'prisma/schema.prisma', '--file', 'prisma/migrations/20261111090000_agent_run_leases/migration.sql'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 30_000,
    });
    if (migration.status !== 0) throw new Error('Agent lease migration failed in the isolated verification schema');
    first = new AgentRunLeaseService(prisma);
    second = new AgentRunLeaseService(prisma);
  }, 180_000);

  afterAll(async () => {
    first?.onModuleDestroy(); second?.onModuleDestroy();
    await prisma?.$disconnect();
    // Only this suite's exact generated schema is removable.
    if (created && /^agent_run_test_[a-f0-9]{32}$/.test(schema)) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  async function scope() {
    const conversation = await prisma.conversation.create({ data: { tenantId, userId } });
    return { tenantId, userId, conversationId: conversation.id };
  }
  async function expire(handle: AgentRunHandle) {
    const past = new Date(Date.now() - 120_000);
    await prisma.$transaction([
      prisma.conversation.update({ where: { id: handle.conversationId }, data: { activeRunLeaseUntil: past } }),
      prisma.agentRunLease.update({ where: { id: handle.agentRunId }, data: { expiresAt: past } }),
    ]);
  }
  async function dependents(handle: AgentRunHandle) {
    const project = await prisma.workstationProject.create({ data: { tenantId, userId, name: 'Lease verification' } });
    const task = await prisma.workstationTask.create({ data: {
      tenantId, userId, projectId: project.id, title: 'Test task', goal: 'Verify interruption', templateKey: 'custom', mode: 'plan', plan: 'Test only',
      status: 'running', conversationId: handle.conversationId, agentRunId: handle.agentRunId, runToken: randomUUID(),
    } });
    const approval = await prisma.toolApprovalRequest.create({ data: {
      tenantId, userId, conversationId: handle.conversationId, agentRunId: handle.agentRunId, toolName: 'verification_only', toolUseId: randomUUID(), input: {}, expiresAt: new Date(Date.now() + 300_000),
    } });
    return { task, approval };
  }

  it('migrates legacy active state safely and preserves existing messages and artifacts', async () => {
    expect(await prisma.workstationTask.findUnique({ where: { id: legacy.taskId } })).toMatchObject({ status: 'failed', runToken: null, version: 2 });
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: legacy.approvalId } })).status).toBe('expired');
    expect((await prisma.message.findUniqueOrThrow({ where: { id: legacy.messageId } })).content).toEqual({ text: 'Existing result remains intact' });
    expect((await prisma.workstationArtifact.findUniqueOrThrow({ where: { id: legacy.artifactId } })).content).toBe('Existing result remains intact');
  });

  it('permits exactly one of eight claims across two service instances', async () => {
    const input = await scope();
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? first : second).acquire(input)));
    const winners = results.filter((item): item is PromiseFulfilledResult<AgentRunHandle> => item.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    expect(await prisma.agentRunLease.count({ where: { conversationId: input.conversationId } })).toBe(1);
    await first.finish(winners[0].value, 'succeeded');
  });
  it('rolls back protected writes together with a failed fenced operation', async () => {
    const handle = await first.acquire(await scope());
    await expect(first.withFence(handle, async (db) => {
      await db.message.create({ data: { conversationId: handle.conversationId, role: 'assistant', content: { text: 'must roll back' } } });
      await db.conversation.update({ where: { id: handle.conversationId }, data: { title: 'must roll back' } });
      throw new Error('delivery failed');
    })).rejects.toThrow('delivery failed');
    expect(await prisma.message.count({ where: { conversationId: handle.conversationId } })).toBe(0);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: handle.conversationId } })).title).toBeNull();
  });
  it('reclaims an expired run with a new ID and refuses the previous writer and heartbeat', async () => {
    const handle = await first.acquire(await scope());
    const { task, approval } = await dependents(handle);
    await expire(handle);
    const replacement = await second.acquire(handle);
    expect(replacement.agentRunId).not.toBe(handle.agentRunId);
    const operation = vi.fn();
    await expect(first.withFence(handle, operation)).rejects.toThrow('agent_run_not_active');
    await expect(first.renew(handle)).rejects.toThrow('agent_run_not_active');
    expect(operation).not.toHaveBeenCalled();
    expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { id: handle.agentRunId } })).status).toBe('interrupted');
    expect(await prisma.workstationTask.findUnique({ where: { id: task.id } })).toMatchObject({ status: 'failed', runToken: null });
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('expired');
    await expect(first.finish(handle, 'succeeded')).rejects.toThrow('agent_run_not_active');
    await second.withFence(replacement, async () => {});
  });
  it('never resurrects an expired lease even before another server claims it', async () => {
    const handle = await first.acquire(await scope());
    await expire(handle);
    await expect(first.renew(handle)).rejects.toThrow('agent_run_not_active');
    await expect(first.withFence(handle, async () => {})).rejects.toThrow('agent_run_not_active');
  });
  it('recovers stranded tasks and pending approvals without touching a live neighbor', async () => {
    const dead = await first.acquire(await scope()), live = await second.acquire(await scope());
    const deadRows = await dependents(dead), liveRows = await dependents(live);
    await expire(dead);
    await Promise.all([first.recoverExpired(), second.recoverExpired()]);
    expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { id: dead.agentRunId } })).status).toBe('interrupted');
    expect(await prisma.workstationTask.findUnique({ where: { id: deadRows.task.id } })).toMatchObject({ status: 'failed', runToken: null, version: 2 });
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: deadRows.approval.id } })).status).toBe('expired');
    expect((await prisma.workstationTask.findUniqueOrThrow({ where: { id: liveRows.task.id } })).status).toBe('running');
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: liveRows.approval.id } })).status).toBe('pending');
    await second.withFence(live, async () => {});
  });
  it('checks tenant, user and process ownership on protected writes', async () => {
    const handle = await first.acquire(await scope());
    for (const wrong of [{ ...handle, tenantId: randomUUID() }, { ...handle, userId: randomUUID() }, { ...handle, ownerId: randomUUID() }]) {
      await expect(first.withFence(wrong, async () => {})).rejects.toThrow('agent_run_not_active');
    }
    await expect(second.acquire({ ...handle, userId: randomUUID() })).rejects.toThrow('agent_conversation_unavailable');
  });
  it('releases only its own active run and preserves approved decisions as audit data', async () => {
    const handle = await first.acquire(await scope());
    const { task, approval } = await dependents(handle);
    await prisma.toolApprovalRequest.update({ where: { id: approval.id }, data: { status: 'approved' } });
    await first.finish(handle, 'canceled');
    await first.finish(handle, 'failed');
    expect((await prisma.agentRunLease.findUniqueOrThrow({ where: { id: handle.agentRunId } })).status).toBe('canceled');
    expect((await prisma.workstationTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('failed');
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('approved');
    const next = await second.acquire(handle);
    await first.finish(handle, 'succeeded');
    await second.withFence(next, async () => {});
  });
  it('renews both the conversation fence and the durable run using the database clock', async () => {
    const handle = await first.acquire(await scope());
    await first.renew(handle);
    const run = await prisma.agentRunLease.findUniqueOrThrow({ where: { id: handle.agentRunId } });
    const conversation = await prisma.conversation.findUniqueOrThrow({ where: { id: handle.conversationId } });
    expect(conversation.activeRunLeaseUntil).toEqual(run.expiresAt);
    expect(run.expiresAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
  });
  it('reconciles cross-instance approval and never reuses that decision after interruption', async () => {
    const handle = await first.acquire(await scope());
    const creator = new ApprovalService(prisma), decider = new ApprovalService(prisma);
    const pending = await creator.createPending({ ...handle, toolName: 'verification_only', toolUseId: randomUUID(), toolInput: { test: true } });
    await decider.decide({ approvalId: pending.approvalId, tenantId, decidedBy: userId, status: 'approved' });
    await expect(creator.waitFor(pending.approvalId, undefined, undefined, handle.agentRunId)).resolves.toEqual({ status: 'approved' });
    await expire(handle);
    const replacement = await second.acquire(handle);
    await expect(creator.waitFor(pending.approvalId, undefined, undefined, handle.agentRunId)).rejects.toThrow('agent_run_not_active');
    await expect(creator.waitFor(pending.approvalId, undefined, undefined, replacement.agentRunId)).rejects.toThrow('agent_run_not_active');
    expect((await prisma.toolApprovalRequest.findUniqueOrThrow({ where: { id: pending.approvalId } })).status).toBe('approved');
    await creator.onModuleDestroy(); await decider.onModuleDestroy();
  });
  it('merges concurrent scratchpad appends across replicas without replacing either entry', async () => {
    const input = await scope();
    const left = new ScratchpadService(prisma), right = new ScratchpadService(prisma);
    try {
      await Promise.all([left.ensureHydrated(input.conversationId), right.ensureHydrated(input.conversationId)]);
      await Promise.all([left.write(input.conversationId, 'SKU-A'), right.write(input.conversationId, 'ASIN-B')]);
      await Promise.all([left.onModuleDestroy(), right.onModuleDestroy()]);
      const fresh = new ScratchpadService(prisma);
      expect((await fresh.read(input.conversationId)).map((entry) => entry.note).sort()).toEqual(['ASIN-B', 'SKU-A']);
      await fresh.onModuleDestroy();
    } finally { await left.onModuleDestroy(); await right.onModuleDestroy(); }
  });
  it('passes the existing workstation delivery verifier with durable run identities', async () => {
    const result = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/verify-workstation-delivery.ts'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: isolatedUrl }, encoding: 'utf8', timeout: 25_000,
    });
    if (result.status !== 0) throw new Error(`Isolated delivery verification failed (exit ${result.status})`);
    expect(result.stdout).toContain('"providerCalls": 0');
  }, 30_000);
});
