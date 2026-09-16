import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/** 7 天默认过期。 */
export const DEFAULT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/** 受控目标——controller / interceptor 都用同一份白名单。 */
export const APPROVAL_TARGETS = [
  'publish_listing',
  'send_email',
  'spend_over_usd',
  'delete_data',
  'custom',
] as const;

export type ApprovalTarget = (typeof APPROVAL_TARGETS)[number];

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface ApprovalThreshold {
  /** spend_over_usd: 美元金额阈值；小于该值无需审批。 */
  amount?: number;
  /** send_email: 收件人数阈值；小于该值无需审批。 */
  recipients?: number;
  /** delete_data: 是否对所有删除都强制审批（默认 true）。 */
  alwaysRequire?: boolean;
  /** custom: 任意自定义键值，供调用方自行解释。 */
  [key: string]: unknown;
}

export interface CheckApprovalContext {
  /** spend_over_usd: 本次将花的美元数。 */
  amountUsd?: number;
  /** send_email: 本次群发的人数。 */
  recipientCount?: number;
  /** custom: 任意上下文，给阈值判断用。 */
  [key: string]: unknown;
}

/**
 * ApprovalService —— HITL 审批门面。
 *
 * 三个职责：
 *   1. checkRequiresApproval(tenantId, target, ctx?) —— 查 policy + 比对阈值，
 *      返回 boolean。开放默认（无 policy 视为不需审批）。
 *   2. create / approve / deny / listPending —— request 生命周期。
 *   3. policy CRUD —— /settings/approvals 页面写入。
 *
 * 与 GuardrailService 风格保持一致：tenant scoped、读写都走 prisma，
 * Logger 异常容忍。
 */
@Injectable()
export class ApprovalService {
  private readonly logger = new Logger(ApprovalService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─────────────── policy CRUD ───────────────

  listPolicies(tenantId: string) {
    return this.prisma.approvalPolicy.findMany({
      where: { tenantId },
      orderBy: [{ enabled: 'desc' }, { target: 'asc' }],
    });
  }

  async upsertPolicy(input: {
    tenantId: string;
    target: string;
    threshold?: ApprovalThreshold | null;
    requireApproval?: boolean;
    enabled?: boolean;
  }) {
    this.assertTarget(input.target);
    const data = {
      threshold: (input.threshold ?? null) as any,
      requireApproval: input.requireApproval ?? true,
      enabled: input.enabled ?? true,
    };
    return this.prisma.approvalPolicy.upsert({
      where: { tenantId_target: { tenantId: input.tenantId, target: input.target } },
      create: { tenantId: input.tenantId, target: input.target, ...data },
      update: data,
    });
  }

  async deletePolicy(tenantId: string, id: string) {
    const p = await this.prisma.approvalPolicy.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('policy not found');
    await this.prisma.approvalPolicy.delete({ where: { id } });
    return { ok: true };
  }

  // ─────────────── 阈值检查 ───────────────

  /**
   * 给定 (tenantId, target, ctx)，回答"这次动作是否要走审批流？"。
   *
   * 规则：
   *   - 没有 policy 或 disabled → false（开放默认）
   *   - requireApproval=false → false
   *   - 有 threshold 时：依 target 不同语义比对；若不达阈值 → false
   *   - 其它情况 → true
   */
  async checkRequiresApproval(
    tenantId: string,
    target: string,
    ctx: CheckApprovalContext = {},
  ): Promise<boolean> {
    const policy = await this.prisma.approvalPolicy.findUnique({
      where: { tenantId_target: { tenantId, target } },
    });
    if (!policy || !policy.enabled) return false;
    if (!policy.requireApproval) return false;

    const threshold = (policy.threshold as ApprovalThreshold | null) ?? null;
    if (!threshold) return true;

    switch (target) {
      case 'spend_over_usd': {
        const limit = typeof threshold.amount === 'number' ? threshold.amount : 0;
        const amount = typeof ctx.amountUsd === 'number' ? ctx.amountUsd : Infinity;
        return amount >= limit;
      }
      case 'send_email': {
        const limit = typeof threshold.recipients === 'number' ? threshold.recipients : 0;
        const count =
          typeof ctx.recipientCount === 'number' ? ctx.recipientCount : Infinity;
        return count >= limit;
      }
      case 'delete_data': {
        // 默认所有删除都要审批；显式 alwaysRequire=false 才放行。
        return threshold.alwaysRequire !== false;
      }
      default:
        return true;
    }
  }

  // ─────────────── request 生命周期 ───────────────

  async create(input: {
    tenantId: string;
    target: string;
    payload: Record<string, unknown>;
    requestedById: string;
    expiresAt?: Date;
  }) {
    this.assertTarget(input.target);
    if (!input.requestedById) throw new BadRequestException('requestedById required');
    const expiresAt = input.expiresAt ?? new Date(Date.now() + DEFAULT_EXPIRY_MS);
    return this.prisma.approvalRequest.create({
      data: {
        tenantId: input.tenantId,
        target: input.target,
        payloadJson: (input.payload ?? {}) as any,
        requestedById: input.requestedById,
        expiresAt,
        status: 'pending',
      },
    });
  }

  async get(tenantId: string, id: string) {
    const r = await this.prisma.approvalRequest.findFirst({ where: { id, tenantId } });
    if (!r) throw new NotFoundException('approval request not found');
    return r;
  }

  /** 管理员视角：拉某租户所有 pending。filter 可选 target。 */
  listPending(tenantId: string, filter: { target?: string; limit?: number } = {}) {
    return this.prisma.approvalRequest.findMany({
      where: {
        tenantId,
        status: 'pending',
        ...(filter.target ? { target: filter.target } : {}),
      },
      orderBy: { requestedAt: 'desc' },
      take: filter.limit ?? 100,
    });
  }

  /** 用户视角：列出我自己提交的、还在 pending 的。 */
  listMine(tenantId: string, requestedById: string, limit = 50) {
    return this.prisma.approvalRequest.findMany({
      where: { tenantId, requestedById, status: 'pending' },
      orderBy: { requestedAt: 'desc' },
      take: limit,
    });
  }

  /** 历史记录（已批/已驳/已过期），用于审计与回溯。 */
  listHistory(
    tenantId: string,
    filter: { status?: ApprovalStatus; target?: string; limit?: number } = {},
  ) {
    return this.prisma.approvalRequest.findMany({
      where: {
        tenantId,
        ...(filter.status ? { status: filter.status } : { status: { not: 'pending' } }),
        ...(filter.target ? { target: filter.target } : {}),
      },
      orderBy: { requestedAt: 'desc' },
      take: filter.limit ?? 100,
    });
  }

  async approve(tenantId: string, id: string, byUserId: string, reason?: string) {
    return this.transition(tenantId, id, byUserId, 'approved', reason);
  }

  async deny(tenantId: string, id: string, byUserId: string, reason?: string) {
    return this.transition(tenantId, id, byUserId, 'denied', reason);
  }

  /** 把指定 request 强制过期（cron 用，外部一般不直接调）。 */
  async expire(id: string, reason = 'auto-expired after deadline') {
    return this.prisma.approvalRequest.update({
      where: { id },
      data: {
        status: 'expired',
        reviewedAt: new Date(),
        reason,
      },
    });
  }

  /** 一次性扫描并自动驳回所有过期的 pending。返回处理数量。 */
  async sweepExpired(now: Date = new Date()): Promise<{ expired: number }> {
    const stale = await this.prisma.approvalRequest.findMany({
      where: { status: 'pending', expiresAt: { lte: now } },
      select: { id: true },
    });
    if (stale.length === 0) return { expired: 0 };
    const ids = stale.map((s) => s.id);
    await this.prisma.approvalRequest.updateMany({
      where: { id: { in: ids } },
      data: {
        status: 'expired',
        reviewedAt: now,
        reason: 'auto-expired (7 day deadline)',
      },
    });
    this.logger.log(`sweepExpired processed=${ids.length}`);
    return { expired: ids.length };
  }

  // ─────────────── helpers ───────────────

  private async transition(
    tenantId: string,
    id: string,
    byUserId: string,
    nextStatus: 'approved' | 'denied',
    reason?: string,
  ) {
    const existing = await this.prisma.approvalRequest.findFirst({
      where: { id, tenantId },
    });
    if (!existing) throw new NotFoundException('approval request not found');
    if (existing.status !== 'pending') {
      throw new BadRequestException(
        `cannot ${nextStatus} request in status "${existing.status}"`,
      );
    }
    if (existing.expiresAt.getTime() <= Date.now()) {
      // 抢先标过期，避免审一个已死的单据
      await this.expire(existing.id, 'expired before review');
      throw new BadRequestException('request already expired');
    }
    if (!byUserId) throw new ForbiddenException('reviewer required');
    return this.prisma.approvalRequest.update({
      where: { id },
      data: {
        status: nextStatus,
        reviewedById: byUserId,
        reviewedAt: new Date(),
        reason: reason ?? null,
      },
    });
  }

  private assertTarget(target: string) {
    if (!(APPROVAL_TARGETS as readonly string[]).includes(target)) {
      throw new BadRequestException(
        `invalid target "${target}". allowed: ${APPROVAL_TARGETS.join(', ')}`,
      );
    }
  }
}
