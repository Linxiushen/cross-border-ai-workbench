import { Logger } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';

interface PresenceUser {
  userId: string;
  email: string;
  tenantId: string;
  socketId: string;
  joinedAt: number;
}

/**
 * PresenceGateway — Socket.IO 实时存在感
 *
 * 路径: /api/v1/ws
 * 鉴权: 连接 query.token = JWT access token
 *
 * Rooms: 一个 tenant 一个 room (`tenant:<id>`)
 * 事件:
 *   client → server: `typing`, `cursor`, `ping`
 *   server → client: `presence:join`, `presence:leave`, `presence:list`, `typing`, `notification`
 */
@WebSocketGateway({
  path: '/api/v1/ws',
  cors: { origin: true, credentials: true },
  transports: ['websocket', 'polling'],
})
export class PresenceGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() io!: Server;
  private readonly logger = new Logger(PresenceGateway.name);
  /** tenantId → set of users currently online */
  private readonly tenants = new Map<string, Map<string, PresenceUser>>();

  constructor(private readonly jwt: JwtService) {}

  async handleConnection(client: Socket) {
    const token = (client.handshake.auth?.token as string) || (client.handshake.query.token as string);
    if (!token) {
      client.emit('error', { message: 'auth required' });
      client.disconnect(true);
      return;
    }
    try {
      const payload = await this.jwt.verifyAsync(token);
      const user: PresenceUser = {
        userId: payload.sub,
        email: payload.email,
        tenantId: payload.tenant_id,
        socketId: client.id,
        joinedAt: Date.now(),
      };
      (client.data as any).user = user;
      const room = `tenant:${user.tenantId}`;
      client.join(room);

      const tenantUsers = this.tenants.get(user.tenantId) ?? new Map();
      tenantUsers.set(client.id, user);
      this.tenants.set(user.tenantId, tenantUsers);

      // 通知 tenant 内其他成员
      client.to(room).emit('presence:join', { email: user.email, userId: user.userId });
      // 给自己发当前在线列表
      const list = Array.from(tenantUsers.values()).map((u) => ({
        userId: u.userId, email: u.email, joinedAt: u.joinedAt,
      }));
      client.emit('presence:list', list);
      this.logger.log(`[connect] ${user.email} tenant=${user.tenantId} (${tenantUsers.size} online)`);
    } catch (e: any) {
      this.logger.warn(`[connect] auth failed: ${e.message}`);
      client.emit('error', { message: 'invalid token' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const user = (client.data as any)?.user as PresenceUser | undefined;
    if (!user) return;
    const tenantUsers = this.tenants.get(user.tenantId);
    if (tenantUsers) {
      tenantUsers.delete(client.id);
      if (tenantUsers.size === 0) this.tenants.delete(user.tenantId);
    }
    client.to(`tenant:${user.tenantId}`).emit('presence:leave', { userId: user.userId, email: user.email });
    this.logger.log(`[disconnect] ${user.email}`);
  }

  @SubscribeMessage('typing')
  onTyping(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId: string; typing: boolean }) {
    const user = (client.data as any)?.user as PresenceUser;
    if (!user) return;
    client.to(`tenant:${user.tenantId}`).emit('typing', {
      userId: user.userId,
      email: user.email,
      conversationId: body.conversationId,
      typing: body.typing,
    });
  }

  @SubscribeMessage('ping')
  onPing(@ConnectedSocket() client: Socket) {
    return { pong: Date.now() };
  }

  /** 服务端主动给租户广播通知（其他 service 注入本 gateway 调用） */
  broadcastToTenant(tenantId: string, event: string, payload: any) {
    this.io.to(`tenant:${tenantId}`).emit(event, payload);
  }
}
