import { Injectable, Logger, Optional, NotFoundException, ForbiddenException, BadRequestException, ConflictException, OnModuleDestroy } from '@nestjs/common';
import { ToolApprovalRequest } from '@prisma/client';
import { PrismaService } from '../../../common/prisma.service';
import { agentRunDatabaseNow, assertLiveAgentRun } from './agent-run-lease.service';

export type ApprovalDecision = { status: 'approved' | 'rejected'; note?: string };

interface PendingWaiter {
  approvalId: string;
  agentRunId: string;
  resolve: (d: ApprovalDecision) => void;
  reject: (err: Error) => void;
  reconcile: () => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000; // 5 分钟没人审批 → 自动 expired

/**
 * Human-in-the-Loop Approval —— 对 requiresApproval=true 的工具，运行时挂起等用户决定。
 *
 * 流程:
 *   runtime: 调用 createPending() → DB 写 pending 行 → 流推 'tool_approval_request' 事件 → await waitFor()
 *   前端: 显示 modal "agent 想调 image_generate(批量 50 张)，approve / reject?"
 *   user: POST /agent/approvals/:id/{approve|reject} → controller 调 decide() → 唤醒 waiter
 *   runtime: 收到 decision，approved → 执行 tool；rejected → 抛 'user_rejected' error
 *
 * 设计权衡:
 *   - DB 是真相；内存 waiter 加速本进程决策，短轮询接收其他实例的决策
 *   - 租户和用户权限、过期时间以及 pending 状态都在更新时重新验证
 *   - 5 min timeout 防止 waiter 永远卡死（用户关浏览器了）
 */
@Injectable()
export class ApprovalService implements OnModuleDestroy {
  private readonly logger = new Logger(ApprovalService.name);
  private waiters = new Map<string, PendingWaiter>();

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  /**
   * runtime 创建 pending 请求并返回 approvalId.
   * 调用方拿到 id 后应推 SSE 事件并 await waitFor(id, timeout).
   */
  async createPending(input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    agentRunId?: string;
    toolName: string;
    toolUseId: string;
    toolInput: any;
    reason?: string;
    timeoutMs?: number;
  }): Promise<{ approvalId: string; expiresAt: string }> {
    if (!this.prisma) throw new Error('prisma not available');
    if (!input.agentRunId) throw new Error('agent_run_not_active');
    const timeoutMs = Math.min(Math.max(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1), DEFAULT_TIMEOUT_MS);
    const { row, expiresAt } = await this.prisma.$transaction(async (db) => {
      await assertLiveAgentRun(db, { agentRunId: input.agentRunId!, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId });
      const expiresAt = new Date((await agentRunDatabaseNow(db)).getTime() + timeoutMs);
      const row = await db.toolApprovalRequest.create({
        data: {
          tenantId: input.tenantId,
          userId: input.userId,
          conversationId: input.conversationId,
          agentRunId: input.agentRunId,
          toolName: input.toolName,
          toolUseId: input.toolUseId,
          input: input.toolInput as any,
          reason: input.reason ?? null,
          expiresAt,
        },
      });
      return { row, expiresAt };
    });
    return { approvalId: row.id, expiresAt: expiresAt.toISOString() };
  }

  /**
   * 阻塞等待用户决定。timeout 后抛 'timeout' 错误（业务层应当 reject 这次 tool_use）。
   * 同一 approvalId 只能 wait 一次（waiter map 是 1:1）。
   */
  waitFor(approvalId: string, timeoutMs: number = DEFAULT_TIMEOUT_MS, signal?: AbortSignal, agentRunId?: string): Promise<ApprovalDecision> {
    if (!this.prisma) return Promise.reject(new Error('approval_state_unavailable'));
    if (!agentRunId) return Promise.reject(new Error('agent_run_not_active'));
    if (this.waiters.has(approvalId)) return Promise.reject(new Error('approval_already_waiting'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer); clearInterval(poller);
        this.waiters.delete(approvalId);
        signal?.removeEventListener('abort', onAbort);
      };
      const finish = (decision?: ApprovalDecision, error?: Error) => {
        if (settled) return;
        settled = true; cleanup();
        if (error) reject(error); else resolve(decision!);
      };
      const onAbort = () => {
        void this.prisma?.toolApprovalRequest.updateMany({ where: { id: approvalId, agentRunId, status: 'pending' }, data: { status: 'expired' } }).catch(() => {});
        finish(undefined, new Error('approval_cancelled'));
      };
      const timer = setTimeout(() => {
        void this.prisma?.toolApprovalRequest.updateMany({ where: { id: approvalId, agentRunId, status: 'pending' }, data: { status: 'expired' } }).catch(() => {});
        finish(undefined, new Error('approval_timeout'));
      }, Math.min(Math.max(timeoutMs, 1), DEFAULT_TIMEOUT_MS));
      let checking = false;
      let reconcileRequested = false;
      const checkPersistedDecision = async () => {
        if (settled) return;
        if (checking) { reconcileRequested = true; return; }
        checking = true;
        try {
          const result = await this.prisma!.$transaction(async (db) => {
            const row = await db.toolApprovalRequest.findUnique({ where: { id: approvalId } });
            if (!row) return { error: 'approval_not_found' } as const;
            // A persisted decision authorizes this exact live run only. A new
            // process may not attach to old approvals as an execution checkpoint.
            if (row.agentRunId !== agentRunId) return { error: 'agent_run_not_active' } as const;
            try { await assertLiveAgentRun(db, { agentRunId, tenantId: row.tenantId, userId: row.userId, conversationId: row.conversationId }); }
            catch (error) {
              if ((error as Error)?.message !== 'agent_run_not_active') throw error;
              await db.toolApprovalRequest.updateMany({ where: { id: approvalId, agentRunId, status: 'pending' }, data: { status: 'expired' } });
              return { error: 'agent_run_not_active' } as const;
            }
            const now = await agentRunDatabaseNow(db);
            if (row.expiresAt <= now || !['pending', 'approved', 'rejected'].includes(row.status)) {
              await db.toolApprovalRequest.updateMany({ where: { id: approvalId, agentRunId, status: 'pending' }, data: { status: 'expired' } });
              return { error: 'approval_expired' } as const;
            }
            return { row } as const;
          });
          if (settled) return;
          if ('error' in result) return finish(undefined, new Error(result.error));
          const row = result.row;
          if (row.status !== 'pending') finish({ status: row.status as ApprovalDecision['status'], ...(row.decisionNote ? { note: row.decisionNote } : {}) });
        } catch { finish(undefined, new Error('approval_state_unavailable')); }
        finally {
          checking = false;
          // A local decision racing a poll should wake immediately after that
          // read, without paying the next 1.5-second cross-node polling delay.
          if (reconcileRequested && !settled) { reconcileRequested = false; void checkPersistedDecision(); }
        }
      };
      // Register first, then reconcile DB: approval may have arrived between the
      // SSE event and waitFor. Polling also supports decisions on another node.
      const poller = setInterval(() => { void checkPersistedDecision(); }, 1500);
      poller.unref();
      this.waiters.set(approvalId, { approvalId, agentRunId, resolve: (d) => finish(d), reject: (e) => finish(undefined, e), reconcile: () => { void checkPersistedDecision(); }, timer });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else void checkPersistedDecision();
    });
  }

  /** 由 controller 在用户点 approve/reject 后调用 */
  async decide(input: {
    approvalId: string;
    tenantId: string;
    status: 'approved' | 'rejected';
    decidedBy: string;
    note?: string;
    allowTenantAdmin?: boolean;
  }): Promise<{ status: 'approved' | 'rejected' }> {
    if (!this.prisma) throw new Error('prisma not available');
    const result = await this.prisma.$transaction(async (db) => {
      const row = await db.toolApprovalRequest.findUnique({
        where: { id: input.approvalId },
      });
      if (!row || row.tenantId !== input.tenantId) throw new NotFoundException('approval not found');
      if (row.status !== 'pending') {
        throw new BadRequestException(`approval already ${row.status}`);
      }
      if (row.userId !== input.decidedBy && !input.allowTenantAdmin) {
        throw new ForbiddenException('not authorized to decide on this approval');
      }
      let interrupted = !row.agentRunId;
      if (row.agentRunId) {
        try { await assertLiveAgentRun(db, { agentRunId: row.agentRunId, tenantId: row.tenantId, userId: row.userId, conversationId: row.conversationId }); }
        catch (error) {
          if ((error as Error)?.message !== 'agent_run_not_active') throw error;
          interrupted = true;
        }
      }
      const now = await agentRunDatabaseNow(db);
      if (interrupted || row.expiresAt.getTime() <= now.getTime()) {
        await db.toolApprovalRequest.updateMany({ where: { id: row.id, tenantId: input.tenantId, agentRunId: row.agentRunId, status: 'pending' }, data: { status: 'expired' } });
        return { interrupted };
      }
      const changed = await db.toolApprovalRequest.updateMany({
        where: { id: input.approvalId, tenantId: input.tenantId, agentRunId: row.agentRunId, status: 'pending', expiresAt: { gt: now } },
        data: {
          status: input.status,
          decidedBy: input.decidedBy,
          decisionNote: input.note ?? null,
          decidedAt: now,
        },
      });
      if (!changed.count) throw new ConflictException('approval no longer pending');
      return { decided: true };
    });
    if (!('decided' in result)) {
      const waiter = this.waiters.get(input.approvalId);
      waiter?.reject(new Error(result.interrupted ? 'agent_run_not_active' : 'approval_expired'));
      throw new BadRequestException(result.interrupted ? '执行已中断，旧审批不可继续；请核对已有结果并重新发起任务' : 'approval expired');
    }
    // 唤醒等待者（如果还在本进程）
    const w = this.waiters.get(input.approvalId);
    if (w) {
      // Re-read the durable decision and live lease before waking the runtime.
      // The local waiter is only a latency optimization, never authorization.
      // Its normal poller performs the same check across server instances.
      w.reconcile();
    } else {
      this.logger.warn(`decided ${input.approvalId} but no in-process waiter — runtime likely on another node`);
    }
    return { status: input.status };
  }

  /** 列出某对话的 pending 请求（前端刷新页面后还能恢复 modal） */
  async listPendingForConversation(tenantId: string, userId: string, conversationId: string) {
    if (!this.prisma) return [];
    const now = await agentRunDatabaseNow(this.prisma);
    const rows = await this.prisma.toolApprovalRequest.findMany({
      where: { tenantId, userId, conversationId, status: 'pending', expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return this.livePending(rows);
  }

  /** Admin 视角：本租户所有 pending（按对话分组前端再分） */
  async listPendingForTenant(tenantId: string) {
    if (!this.prisma) return [];
    const now = await agentRunDatabaseNow(this.prisma);
    const rows = await this.prisma.toolApprovalRequest.findMany({
      where: { tenantId, status: 'pending', expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return this.livePending(rows);
  }

  private async livePending(rows: ToolApprovalRequest[]): Promise<ToolApprovalRequest[]> {
    const results = await Promise.all(rows.map((row) => this.prisma!.$transaction(async (db) => {
      let live = !!row.agentRunId;
      if (row.agentRunId) {
        try { await assertLiveAgentRun(db, { agentRunId: row.agentRunId, tenantId: row.tenantId, userId: row.userId, conversationId: row.conversationId }); }
        catch (error) {
          if ((error as Error)?.message !== 'agent_run_not_active') throw error;
          live = false;
        }
      }
      if (live && row.expiresAt > await agentRunDatabaseNow(db)) return row;
      await db.toolApprovalRequest.updateMany({ where: { id: row.id, agentRunId: row.agentRunId, status: 'pending' }, data: { status: 'expired' } });
      return null;
    })));
    return results.filter((row): row is ToolApprovalRequest => row !== null);
  }

  async onModuleDestroy(): Promise<void> {
    const pending = [...this.waiters.values()];
    for (const waiter of pending) waiter.reject(new Error('approval_runtime_stopped'));
    await Promise.allSettled(pending.map((waiter) => this.prisma?.toolApprovalRequest.updateMany({
      where: { id: waiter.approvalId, agentRunId: waiter.agentRunId, status: 'pending' }, data: { status: 'expired' },
    })));
  }

  /**
   * 批量审批 —— 全部 approve 或全部 reject。
   * 用法: admin 看到一批 image_generate 请求确认没问题，一次性放行。
   * 单条失败不会让整批失败，返回每条结果。
   */
  async decideMany(input: {
    ids: string[];
    tenantId: string;
    status: 'approved' | 'rejected';
    decidedBy: string;
    note?: string;
    allowTenantAdmin?: boolean;
  }): Promise<Array<{ id: string; ok: boolean; error?: string }>> {
    const out: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of input.ids) {
      try {
        await this.decide({ approvalId: id, tenantId: input.tenantId, status: input.status, decidedBy: input.decidedBy, note: input.note, allowTenantAdmin: input.allowTenantAdmin });
        out.push({ id, ok: true });
      } catch (e: any) {
        out.push({ id, ok: false, error: e.message });
      }
    }
    return out;
  }
}
