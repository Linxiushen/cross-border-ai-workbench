import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter } from 'events';
import { PrismaService } from '../../common/prisma.service';

/**
 * ResourcePresenceService — 资源级在线状态（"谁在看 / 编辑这个工作流"）
 *
 * 与 PresenceGateway（租户级 Socket.IO 在线）互补：
 *   - PresenceGateway 关心"租户内当前在线的人"，全局广播
 *   - ResourcePresenceService 关心"具体资源（workflow/prompt/scan）当前有谁在编辑"
 *
 * 持久化在 ResourcePresence 表，便于 SSR / SSE pull 场景，
 * 同时通过进程内 EventEmitter 把 join / leave 推送给当前实例的 SSE 订阅者。
 *
 * Stale 清理:
 *   每次写或读时顺手 delete lastHeartbeatAt < now - STALE_MS 的会话，
 *   避免依赖 @nestjs/schedule。多实例部署也无需协调 —— 谁先读到谁清。
 */

const STALE_MS = 30_000;
const HEARTBEAT_DEBOUNCE_MS = 5_000;

export type PresenceEventKind = 'join' | 'leave' | 'heartbeat';

export interface PresenceEvent {
  kind: PresenceEventKind;
  tenantId: string;
  resourceType: string;
  resourceId: string;
  sessionId: string;
  userId: string;
  userEmail: string;
  ts: number;
}

export interface PresenceViewer {
  sessionId: string;
  userId: string;
  userEmail: string;
  joinedAt: Date;
  lastHeartbeatAt: Date;
}

function roomKey(tenantId: string, resourceType: string, resourceId: string) {
  return `${tenantId}::${resourceType}::${resourceId}`;
}

@Injectable()
export class ResourcePresenceService {
  private readonly logger = new Logger(ResourcePresenceService.name);
  /** 进程内事件总线 —— SSE 订阅者监听 */
  private readonly bus = new EventEmitter();

  constructor(private readonly prisma: PrismaService) {
    // EventEmitter 默认 10 个 listener 太少（一个房间可能挂多个 SSE）
    this.bus.setMaxListeners(0);
  }

  /**
   * 加入资源观察 —— 写一条 presence 记录并广播 join 事件。
   * sessionId 唯一约束：同一个浏览器 tab 自带 uuid，不会重复。
   * 若同一 sessionId 已存在（例如前端 join 重试），就当成 heartbeat 处理。
   */
  async join(params: {
    tenantId: string;
    userId: string;
    userEmail: string;
    resourceType: string;
    resourceId: string;
    sessionId: string;
  }): Promise<{ sessionId: string; viewers: PresenceViewer[] }> {
    const { tenantId, userId, userEmail, resourceType, resourceId, sessionId } = params;
    await this.purgeStale(tenantId, resourceType, resourceId).catch(() => {});

    const now = new Date();
    const existing = await this.prisma.resourcePresence.findUnique({ where: { sessionId } });
    if (existing) {
      // 同一 session 重新 join：刷新 heartbeat，不再广播 join
      await this.prisma.resourcePresence.update({
        where: { sessionId },
        data: { lastHeartbeatAt: now },
      });
    } else {
      await this.prisma.resourcePresence.create({
        data: {
          tenantId,
          resourceType,
          resourceId,
          userId,
          userEmail,
          sessionId,
          joinedAt: now,
          lastHeartbeatAt: now,
        },
      });
      this.emit({
        kind: 'join',
        tenantId,
        resourceType,
        resourceId,
        sessionId,
        userId,
        userEmail,
        ts: now.getTime(),
      });
      this.logger.debug(`join ${userEmail} → ${resourceType}/${resourceId}`);
    }
    const viewers = await this.listViewers(tenantId, resourceType, resourceId);
    return { sessionId, viewers };
  }

  /**
   * Heartbeat —— 仅当上次心跳超过 debounce 阈值才写 DB，减少写放大。
   * 客户端约定 15s 一次，DB 写入实际约 15s 一次（>5s debounce 通过）。
   */
  async heartbeat(params: { tenantId: string; sessionId: string }): Promise<{ ok: boolean }> {
    const { tenantId, sessionId } = params;
    const row = await this.prisma.resourcePresence.findUnique({ where: { sessionId } });
    if (!row || row.tenantId !== tenantId) return { ok: false };

    const sinceLast = Date.now() - row.lastHeartbeatAt.getTime();
    if (sinceLast >= HEARTBEAT_DEBOUNCE_MS) {
      await this.prisma.resourcePresence.update({
        where: { sessionId },
        data: { lastHeartbeatAt: new Date() },
      });
    }
    return { ok: true };
  }

  /**
   * 主动离开 —— 删除记录并广播 leave。
   * 前端 unmount 时调用；网络抖动情况下若 leave 没送到，purgeStale 兜底。
   */
  async leave(params: { tenantId: string; sessionId: string }): Promise<{ ok: boolean }> {
    const { tenantId, sessionId } = params;
    const row = await this.prisma.resourcePresence.findUnique({ where: { sessionId } });
    if (!row || row.tenantId !== tenantId) return { ok: false };

    await this.prisma.resourcePresence.delete({ where: { sessionId } });
    this.emit({
      kind: 'leave',
      tenantId: row.tenantId,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      sessionId: row.sessionId,
      userId: row.userId,
      userEmail: row.userEmail,
      ts: Date.now(),
    });
    this.logger.debug(`leave ${row.userEmail} ← ${row.resourceType}/${row.resourceId}`);
    return { ok: true };
  }

  /**
   * 当前观察者列表 —— 顺手做 stale 清理。
   * 同一个 userId 多个 tab 都会出现（不去重），上层 UI 用 initials 显示一份就好。
   */
  async listViewers(
    tenantId: string,
    resourceType: string,
    resourceId: string,
  ): Promise<PresenceViewer[]> {
    await this.purgeStale(tenantId, resourceType, resourceId).catch(() => {});
    const rows = await this.prisma.resourcePresence.findMany({
      where: { tenantId, resourceType, resourceId },
      orderBy: { joinedAt: 'asc' },
      select: {
        sessionId: true,
        userId: true,
        userEmail: true,
        joinedAt: true,
        lastHeartbeatAt: true,
      },
    });
    return rows;
  }

  /**
   * 删除心跳过期的会话。删除前先抓出来，删后广播 leave，
   * 让其他 tab 的 UI 也能及时摘掉头像。
   */
  async purgeStale(
    tenantId: string,
    resourceType?: string,
    resourceId?: string,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - STALE_MS);
    const where = {
      tenantId,
      lastHeartbeatAt: { lt: cutoff },
      ...(resourceType ? { resourceType } : {}),
      ...(resourceId ? { resourceId } : {}),
    } as any;

    const stale = await this.prisma.resourcePresence.findMany({
      where,
      select: {
        sessionId: true,
        tenantId: true,
        resourceType: true,
        resourceId: true,
        userId: true,
        userEmail: true,
      },
    });
    if (stale.length === 0) return 0;

    const res = await this.prisma.resourcePresence.deleteMany({ where });
    for (const s of stale) {
      this.emit({
        kind: 'leave',
        tenantId: s.tenantId,
        resourceType: s.resourceType,
        resourceId: s.resourceId,
        sessionId: s.sessionId,
        userId: s.userId,
        userEmail: s.userEmail,
        ts: Date.now(),
      });
    }
    if (res.count > 0) this.logger.debug(`purged ${res.count} stale presence rows`);
    return res.count;
  }

  // ─── SSE 订阅 ───

  subscribe(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    onEvent: (evt: PresenceEvent) => void,
  ): () => void {
    const room = roomKey(tenantId, resourceType, resourceId);
    const handler = (evt: PresenceEvent) => {
      try {
        onEvent(evt);
      } catch {
        // tolerate handler errors
      }
    };
    this.bus.on(room, handler);
    return () => this.bus.off(room, handler);
  }

  private emit(evt: PresenceEvent) {
    const room = roomKey(evt.tenantId, evt.resourceType, evt.resourceId);
    this.bus.emit(room, evt);
  }
}
