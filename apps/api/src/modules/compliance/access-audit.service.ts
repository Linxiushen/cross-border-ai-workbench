import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * 敏感数据访问审计 —— 记录"谁访问了哪些个人数据"，SOC2 CC6/CC7 要求.
 *
 * 其他模块在读/导出/删除个人数据时调 record()；fire-and-forget 不阻塞。
 * 提供按 resource / actor / 时间的查询给合规审计用。
 */
@Injectable()
export class AccessAuditService {
  private readonly logger = new Logger(AccessAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  record(input: {
    tenantId: string;
    actorUserId?: string;
    actorEmail?: string;
    resourceType: string;
    resourceId?: string;
    action: 'read' | 'export' | 'update' | 'delete';
    purpose?: string;
    ip?: string;
    userAgent?: string;
  }): void {
    this.prisma.accessAuditLog
      .create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId ?? null,
          actorEmail: input.actorEmail ?? null,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          action: input.action,
          purpose: input.purpose ?? null,
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
        },
      })
      .catch((e) => this.logger.warn(`access audit failed: ${e.message}`));
  }

  /** 查询 —— 按资源 / actor / 动作过滤 */
  async query(tenantId: string, opts: { resourceType?: string; resourceId?: string; actorUserId?: string; action?: string; limit?: number } = {}) {
    const rows = await this.prisma.accessAuditLog.findMany({
      where: {
        tenantId,
        ...(opts.resourceType ? { resourceType: opts.resourceType } : {}),
        ...(opts.resourceId ? { resourceId: opts.resourceId } : {}),
        ...(opts.actorUserId ? { actorUserId: opts.actorUserId } : {}),
        ...(opts.action ? { action: opts.action } : {}),
      },
      orderBy: { id: 'desc' },
      take: Math.min(opts.limit ?? 100, 500),
    });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }

  /** 统计: 最近 N 天各动作计数 */
  async stats(tenantId: string, days = 30) {
    const since = new Date(Date.now() - days * 86400_000);
    const rows = await this.prisma.accessAuditLog.groupBy({
      by: ['action'],
      where: { tenantId, createdAt: { gte: since } },
      _count: { _all: true },
    });
    return { days, byAction: rows.map((r) => ({ action: r.action, count: r._count._all })) };
  }
}
