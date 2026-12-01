import { ConflictException, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma.service';

export interface AgentRunScope {
  agentRunId: string;
  tenantId: string;
  userId: string;
  conversationId: string;
}
export interface AgentRunHandle extends AgentRunScope { ownerId: string }
type ConversationScope = Omit<AgentRunScope, 'agentRunId'>;
type Db = Prisma.TransactionClient;
type LockedConversation = { activeRunId: string | null; activeRunLeaseUntil: Date | null };
export const AGENT_RUN_LEASE_MS = 60_000;
export const AGENT_RUN_HEARTBEAT_MS = 10_000;
const INTERRUPTED = '执行已中断；已有外部操作可能已完成，请核对产物后手动重试。';

/** PostgreSQL is the clock authority; app nodes may have different clocks. */
export async function agentRunDatabaseNow(db: Db): Promise<Date> {
  const rows = await db.$queryRaw<Array<{ now: Date }>>(Prisma.sql`SELECT clock_timestamp() AS "now"`);
  if (!(rows[0]?.now instanceof Date)) throw new Error('agent_run_clock_unavailable');
  return rows[0].now;
}

async function lockConversation(db: Db, scope: ConversationScope): Promise<LockedConversation | undefined> {
  const rows = await db.$queryRaw<LockedConversation[]>(Prisma.sql`
    SELECT "active_run_id" AS "activeRunId", "active_run_lease_until" AS "activeRunLeaseUntil"
    FROM "conversations"
    WHERE "id" = ${scope.conversationId}::uuid
      AND "tenant_id" = ${scope.tenantId}::uuid AND "user_id" = ${scope.userId}::uuid
    FOR UPDATE`);
  return rows[0];
}

/** Call INSIDE the same short transaction as the protected write. The row lock
 * prevents takeover until that write commits. Never hold it during model/tool I/O. */
export async function assertLiveAgentRun(db: Db, scope: AgentRunScope): Promise<void> {
  if (!scope.agentRunId) throw new ConflictException('agent_run_not_active');
  const conversation = await lockConversation(db, scope);
  const now = await agentRunDatabaseNow(db);
  if (!conversation || conversation.activeRunId !== scope.agentRunId || !conversation.activeRunLeaseUntil || conversation.activeRunLeaseUntil <= now) {
    throw new ConflictException('agent_run_not_active');
  }
  const run = await db.agentRunLease.findFirst({ where: {
    id: scope.agentRunId, tenantId: scope.tenantId, userId: scope.userId,
    conversationId: scope.conversationId, status: 'running', expiresAt: { gt: now },
    ...('ownerId' in scope ? { ownerId: (scope as AgentRunHandle).ownerId } : {}),
  }, select: { id: true } });
  if (!run) throw new ConflictException('agent_run_not_active');
}

@Injectable()
export class AgentRunLeaseService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AgentRunLeaseService.name);
  private readonly ownerId = randomUUID();
  private timer?: NodeJS.Timeout;
  private sweeping = false;
  private stopped = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => this.wakeRecovery(), 15_000);
    this.timer.unref();
    this.wakeRecovery();
  }
  onModuleDestroy() { this.stopped = true; if (this.timer) clearInterval(this.timer); }
  private wakeRecovery() {
    void this.recoverExpired().catch(() => this.logger.warn('Agent execution recovery unavailable; next scan will retry'));
  }

  async acquire(scope: ConversationScope): Promise<AgentRunHandle> {
    scope = { tenantId: scope.tenantId, userId: scope.userId, conversationId: scope.conversationId };
    return this.prisma.$transaction(async (db) => {
      const conversation = await lockConversation(db, scope);
      const now = await agentRunDatabaseNow(db);
      if (!conversation) throw new ConflictException('agent_conversation_unavailable');
      if (conversation.activeRunId && conversation.activeRunLeaseUntil && conversation.activeRunLeaseUntil > now) {
        throw new ConflictException('当前对话仍在执行，请等待完成或取消后重试');
      }
      if (conversation.activeRunId) {
        await db.agentRunLease.updateMany({ where: { id: conversation.activeRunId, status: 'running' }, data: { status: 'interrupted', finishedAt: now } });
        await this.interruptDependents(db, { ...scope, agentRunId: conversation.activeRunId }, now);
      }
      const handle: AgentRunHandle = { ...scope, agentRunId: randomUUID(), ownerId: this.ownerId };
      const expiresAt = new Date(now.getTime() + AGENT_RUN_LEASE_MS);
      await db.agentRunLease.create({ data: {
        id: handle.agentRunId, ...scope, ownerId: this.ownerId, expiresAt, startedAt: now,
      } });
      await db.conversation.update({ where: { id: scope.conversationId }, data: { activeRunId: handle.agentRunId, activeRunLeaseUntil: expiresAt } });
      return handle;
    });
  }

  async withFence<T>(handle: AgentRunHandle, operation: (db: Db) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (db) => {
      await assertLiveAgentRun(db, handle);
      return operation(db);
    });
  }

  async renew(handle: AgentRunHandle): Promise<void> {
    await this.withFence(handle, async (db) => {
      const now = await agentRunDatabaseNow(db);
      const expiresAt = new Date(now.getTime() + AGENT_RUN_LEASE_MS);
      await db.agentRunLease.update({ where: { id: handle.agentRunId }, data: { expiresAt } });
      await db.conversation.update({ where: { id: handle.conversationId }, data: { activeRunLeaseUntil: expiresAt } });
    });
  }

  /** Repeated terminal release is idempotent. Interrupted owners fail closed
   * so the caller cannot publish success after losing the final commit fence. */
  async finish(handle: AgentRunHandle, status: 'succeeded' | 'failed' | 'canceled'): Promise<void> {
    await this.prisma.$transaction(async (db) => {
      const conversation = await lockConversation(db, handle);
      const now = await agentRunDatabaseNow(db);
      const run = await db.agentRunLease.findFirst({ where: {
        id: handle.agentRunId, ownerId: handle.ownerId, tenantId: handle.tenantId,
        userId: handle.userId, conversationId: handle.conversationId,
      }, select: { status: true } });
      if (run && ['succeeded', 'failed', 'canceled'].includes(run.status)) return;
      if (!run || !conversation || conversation.activeRunId !== handle.agentRunId || !conversation.activeRunLeaseUntil || conversation.activeRunLeaseUntil <= now) throw new ConflictException('agent_run_not_active');
      const updated = await db.agentRunLease.updateMany({ where: {
        id: handle.agentRunId, ownerId: handle.ownerId, tenantId: handle.tenantId, userId: handle.userId,
        conversationId: handle.conversationId, status: 'running', expiresAt: { gt: now },
      }, data: { status, finishedAt: now } });
      if (!updated.count) throw new ConflictException('agent_run_not_active');
      if (status !== 'succeeded') await this.interruptDependents(db, handle, now);
      else await db.toolApprovalRequest.updateMany({ where: { agentRunId: handle.agentRunId, status: 'pending' }, data: { status: 'expired', decidedAt: now, decisionNote: '执行已结束' } });
      await db.conversation.update({ where: { id: handle.conversationId }, data: { activeRunId: null, activeRunLeaseUntil: null } });
    });
  }

  private async interruptDependents(db: Db, scope: AgentRunScope, now: Date) {
    const owner = { tenantId: scope.tenantId, userId: scope.userId, conversationId: scope.conversationId, agentRunId: scope.agentRunId };
    await db.workstationTask.updateMany({ where: { ...owner, status: 'running' }, data: {
      status: 'failed', runToken: null, error: INTERRUPTED, finishedAt: now, version: { increment: 1 },
    } });
    await db.toolApprovalRequest.updateMany({ where: { ...owner, status: 'pending' }, data: {
      status: 'expired', decidedAt: now, decisionNote: '原执行已中断；请在新执行中重新审批',
    } });
  }

  /** Bounded, multi-node safe recovery; marks interruption without replaying tools. */
  async recoverExpired(): Promise<void> {
    if (this.sweeping || this.stopped) return;
    this.sweeping = true;
    try {
      const now = await agentRunDatabaseNow(this.prisma);
      const candidates = await this.prisma.agentRunLease.findMany({ where: { status: 'running', expiresAt: { lte: now } }, orderBy: { expiresAt: 'asc' }, take: 50 });
      for (const run of candidates) {
        if (this.stopped) break;
        await this.prisma.$transaction(async (db) => {
          const scope: AgentRunHandle = { agentRunId: run.id, tenantId: run.tenantId, userId: run.userId, conversationId: run.conversationId, ownerId: run.ownerId };
          const conversation = await lockConversation(db, scope);
          const checkedAt = await agentRunDatabaseNow(db);
          const updated = await db.agentRunLease.updateMany({ where: { id: run.id, status: 'running', expiresAt: { lte: checkedAt } }, data: { status: 'interrupted', finishedAt: checkedAt } });
          if (!updated.count) return; // A concurrent heartbeat renewed the lease.
          await this.interruptDependents(db, scope, checkedAt);
          if (conversation?.activeRunId === run.id) await db.conversation.update({ where: { id: run.conversationId }, data: { activeRunId: null, activeRunLeaseUntil: null } });
        });
      }
    } finally { this.sweeping = false; }
  }
}
