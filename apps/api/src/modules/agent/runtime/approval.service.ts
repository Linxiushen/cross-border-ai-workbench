import { Injectable, Logger, Optional, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma.service';

export type ApprovalDecision = { status: 'approved' | 'rejected'; note?: string };

interface PendingWaiter {
  approvalId: string;
  resolve: (d: ApprovalDecision) => void;
  reject: (err: Error) => void;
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
 *   - 单实例内存 waiter 表（同一 Node 进程内 createPending 和 decide 必须在同一台）
 *   - 多实例部署需要 Redis pub/sub 唤醒 —— 目前 LinkFox 单 Node 跑没问题
 *   - DB 表 + in-memory waiter 双写：DB 是真相，waiter 仅加速本进程内的等待者
 *   - 5 min timeout 防止 waiter 永远卡死（用户关浏览器了）
 */
@Injectable()
export class ApprovalService {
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
    toolName: string;
    toolUseId: string;
    toolInput: any;
    reason?: string;
    timeoutMs?: number;
  }): Promise<{ approvalId: string }> {
    if (!this.prisma) throw new Error('prisma not available');
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const expiresAt = new Date(Date.now() + timeoutMs);
    const row = await this.prisma.toolApprovalRequest.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        conversationId: input.conversationId,
        toolName: input.toolName,
        toolUseId: input.toolUseId,
        input: input.toolInput as any,
        reason: input.reason ?? null,
        expiresAt,
      },
    });
    return { approvalId: row.id };
  }

  /**
   * 阻塞等待用户决定。timeout 后抛 'timeout' 错误（业务层应当 reject 这次 tool_use）。
   * 同一 approvalId 只能 wait 一次（waiter map 是 1:1）。
   */
  waitFor(approvalId: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<ApprovalDecision> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(async () => {
        this.waiters.delete(approvalId);
        // 同时把 DB 标记为 expired
        if (this.prisma) {
          await this.prisma.toolApprovalRequest
            .updateMany({
              where: { id: approvalId, status: 'pending' },
              data: { status: 'expired' },
            })
            .catch(() => {});
        }
        reject(new Error('approval_timeout'));
      }, timeoutMs);

      this.waiters.set(approvalId, { approvalId, resolve, reject, timer });
    });
  }

  /** 由 controller 在用户点 approve/reject 后调用 */
  async decide(input: {
    approvalId: string;
    status: 'approved' | 'rejected';
    decidedBy: string;
    note?: string;
  }): Promise<{ status: 'approved' | 'rejected' }> {
    if (!this.prisma) throw new Error('prisma not available');
    const row = await this.prisma.toolApprovalRequest.findUnique({
      where: { id: input.approvalId },
    });
    if (!row) throw new NotFoundException('approval not found');
    if (row.status !== 'pending') {
      throw new BadRequestException(`approval already ${row.status}`);
    }
    if (row.userId !== input.decidedBy && row.tenantId !== input.decidedBy) {
      // 仅本对话的用户（或同租户成员）可以 approve；admin 走另一个路径
      throw new ForbiddenException('not authorized to decide on this approval');
    }
    await this.prisma.toolApprovalRequest.update({
      where: { id: input.approvalId },
      data: {
        status: input.status,
        decidedBy: input.decidedBy,
        decisionNote: input.note ?? null,
        decidedAt: new Date(),
      },
    });
    // 唤醒等待者（如果还在本进程）
    const w = this.waiters.get(input.approvalId);
    if (w) {
      clearTimeout(w.timer);
      this.waiters.delete(input.approvalId);
      w.resolve({ status: input.status, note: input.note });
    } else {
      this.logger.warn(`decided ${input.approvalId} but no in-process waiter — runtime likely on another node`);
    }
    return { status: input.status };
  }

  /** 列出某对话的 pending 请求（前端刷新页面后还能恢复 modal） */
  async listPendingForConversation(conversationId: string) {
    if (!this.prisma) return [];
    return this.prisma.toolApprovalRequest.findMany({
      where: { conversationId, status: 'pending', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Admin 视角：本租户所有 pending（按对话分组前端再分） */
  async listPendingForTenant(tenantId: string) {
    if (!this.prisma) return [];
    return this.prisma.toolApprovalRequest.findMany({
      where: { tenantId, status: 'pending', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
  }

  /**
   * 批量审批 —— 全部 approve 或全部 reject。
   * 用法: admin 看到一批 image_generate 请求确认没问题，一次性放行。
   * 单条失败不会让整批失败，返回每条结果。
   */
  async decideMany(input: {
    ids: string[];
    status: 'approved' | 'rejected';
    decidedBy: string;
    note?: string;
  }): Promise<Array<{ id: string; ok: boolean; error?: string }>> {
    const out: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of input.ids) {
      try {
        await this.decide({ approvalId: id, status: input.status, decidedBy: input.decidedBy, note: input.note });
        out.push({ id, ok: true });
      } catch (e: any) {
        out.push({ id, ok: false, error: e.message });
      }
    }
    return out;
  }
}
