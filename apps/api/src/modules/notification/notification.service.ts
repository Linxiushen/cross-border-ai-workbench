import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { notificationBus } from './notification-bus';

export type NotificationKind = 'info' | 'success' | 'warning' | 'error' | 'campaign' | 'workflow' | 'billing' | 'system';

/**
 * 站内通知系统 —— 写通知 + 偏好控制 + 已读管理 + 数字汇总.
 *
 * 其他模块通过 push() 发通知（workflow 失败 / campaign 发完 / 订阅快到期 等）。
 * push() 会先查用户偏好（NotificationPreference.channels）决定 in-app 是否要建 + email 是否要发。
 *
 * 偏好结构:
 *   channels: { workflow: { inApp: true, email: false }, billing: { inApp: true, email: true } }
 *   quietHours: { start: 22, end: 8 }  —— 该时段不发 email（in-app 仍建）
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async push(input: {
    tenantId: string;
    userId?: string;
    kind: NotificationKind;
    title: string;
    body?: string;
    actionUrl?: string;
  }): Promise<{ id: string } | null> {
    // 检查偏好（仅当指定了 userId）
    if (input.userId) {
      const pref = await this.prisma.notificationPreference.findUnique({
        where: { tenantId_userId: { tenantId: input.tenantId, userId: input.userId } as any },
      });
      const channel = (pref?.channels as any)?.[input.kind];
      if (channel && channel.inApp === false) {
        return null; // 用户明确关了这类 in-app 通知
      }
    }
    const row = await this.prisma.notification.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId ?? null,
        kind: input.kind as any,
        title: input.title,
        body: input.body,
        actionUrl: input.actionUrl,
      },
    });
    // SSE 推送 —— 同步分发给所有在线订阅者(同租户/同用户或全租户广播)
    try {
      notificationBus.emit({
        id: row.id.toString(),
        tenantId: row.tenantId,
        userId: row.userId,
        kind: row.kind as any,
        title: row.title,
        body: row.body,
        actionUrl: row.actionUrl,
        createdAt: row.createdAt.toISOString(),
      });
    } catch (err) {
      this.logger.warn(`bus emit failed: ${(err as Error).message}`);
    }
    return { id: row.id.toString() };
  }

  async list(tenantId: string, userId: string, opts: { unreadOnly?: boolean; limit?: number } = {}) {
    const rows = await this.prisma.notification.findMany({
      where: {
        tenantId,
        OR: [{ userId }, { userId: null }], // null = 全租户广播
        ...(opts.unreadOnly ? { read: false } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(opts.limit ?? 50, 200),
    });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }

  async unreadCount(tenantId: string, userId: string): Promise<number> {
    return this.prisma.notification.count({
      where: { tenantId, OR: [{ userId }, { userId: null }], read: false },
    });
  }

  async markRead(tenantId: string, userId: string, ids: string[]): Promise<{ marked: number }> {
    const r = await this.prisma.notification.updateMany({
      where: {
        id: { in: ids.map((i) => BigInt(i)) },
        tenantId,
        OR: [{ userId }, { userId: null }],
      },
      data: { read: true, readAt: new Date() },
    });
    return { marked: r.count };
  }

  async markAllRead(tenantId: string, userId: string): Promise<{ marked: number }> {
    const r = await this.prisma.notification.updateMany({
      where: { tenantId, OR: [{ userId }, { userId: null }], read: false },
      data: { read: true, readAt: new Date() },
    });
    return { marked: r.count };
  }

  // ─── Preferences ───

  async getPreferences(tenantId: string, userId: string) {
    const pref = await this.prisma.notificationPreference.findUnique({
      where: { tenantId_userId: { tenantId, userId } as any },
    });
    return pref ?? { tenantId, userId, channels: {}, quietHours: null, emailDigest: 'daily' };
  }

  async updatePreferences(tenantId: string, userId: string, input: { channels?: any; quietHours?: any; emailDigest?: string }) {
    return this.prisma.notificationPreference.upsert({
      where: { tenantId_userId: { tenantId, userId } as any },
      create: {
        tenantId,
        userId,
        channels: input.channels ?? {},
        quietHours: input.quietHours ?? null,
        emailDigest: input.emailDigest ?? 'daily',
      },
      update: {
        ...(input.channels ? { channels: input.channels } : {}),
        ...(input.quietHours !== undefined ? { quietHours: input.quietHours } : {}),
        ...(input.emailDigest ? { emailDigest: input.emailDigest } : {}),
      },
    });
  }

  /** 清理 90 天前已读通知 */
  async purgeOld(retentionDays = 90): Promise<{ deleted: number }> {
    const cutoff = new Date(Date.now() - retentionDays * 86400_000);
    const r = await this.prisma.notification.deleteMany({
      where: { read: true, createdAt: { lt: cutoff } },
    });
    return { deleted: r.count };
  }
}
