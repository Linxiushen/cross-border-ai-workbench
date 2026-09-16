import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { NotificationService } from './notification.service';
import { notificationBus } from './notification-bus';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

// Re-export for backwards compat: some modules previously imported the bus and
// event type from this controller file. The canonical home is './notification-bus'.
export { notificationBus } from './notification-bus';
export type { NotificationEvent } from './notification-bus';

/**
 * 通知 SSE 控制器
 *
 * 路由约定:
 *   GET    /notifications/stream                    —— SSE,新通知到达即推
 *   GET    /notifications?unreadOnly=...&limit=...  —— 初始未读列表(已在 NotificationController 注册,这里不重复)
 *   POST   /notifications/:id/mark-read             —— 单条标已读(本控制器独有,与既有批量 mark-read 并存)
 *   POST   /notifications/mark-all-read             —— 已存在,本文件不重复
 *
 * 与既有 NotificationController 的关系:
 *   - 既有控制器:`/notifications` 列表 + `/notifications/mark-read`(批量,body { ids })
 *   - 本控制器:补 SSE 流 + 单条 POST `/notifications/:id/mark-read` 便于 RESTful 使用
 *   - Nest 会把两个 controller 都挂载在同一前缀下,路由互不冲突
 *
 * EventSource 鉴权:
 *   浏览器 EventSource 不能加自定义 Header,这里支持 ?access_token=<jwt> 兜底
 *   (并保留 Authorization: Bearer ... 走 JwtAuthGuard 的标准路径)
 */
@ApiTags('notification')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationSseController {
  constructor(
    private readonly svc: NotificationService,
    private readonly jwt: JwtService,
  ) {}

  /**
   * SSE 长连接 —— 浏览器订阅本租户/本用户的新通知.
   *
   * 由于 EventSource 无法在 header 里携带 JWT,这里把鉴权放到方法体里,
   * 优先从 Authorization: Bearer ... 取,其次接受 ?access_token= 查询参数.
   * 校验通过后挂订阅,15s 一次 keepalive 防代理掐连接.
   */
  @Get('stream')
  async stream(
    @Req() req: any,
    @Res() res: Response,
    @Query('access_token') tokenFromQuery?: string,
  ) {
    const user = await this.resolveUserOrThrow(req, tokenFromQuery);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Nginx
    res.flushHeaders();

    // 连接建立后立刻发一个 hello 事件,客户端确认 channel 活了
    res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

    // 发当前未读数,客户端拿来直接渲染红点
    try {
      const unread = await this.svc.unreadCount(user.tenantId, user.userId);
      res.write(`event: unread-count\ndata: ${JSON.stringify({ count: unread })}\n\n`);
    } catch {
      // tolerate
    }

    const sub = notificationBus.subscribeFor(user.tenantId, user.userId, (evt) => {
      try {
        res.write(`event: notification\ndata: ${JSON.stringify(evt)}\n\n`);
      } catch {
        // 写失败,连接已死,清理
      }
    });

    const keepAlive = setInterval(() => {
      try {
        res.write(`: ka ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);

    const cleanup = () => {
      sub.unsubscribe();
      clearInterval(keepAlive);
      try {
        res.end();
      } catch {
        // ignore
      }
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  /**
   * 单条标已读 —— RESTful 风格. 既有批量端点 POST /notifications/mark-read 仍然保留.
   * 注意:这条路由必须在带参数路由(如 :id)之前声明.NestJS 路由按顺序解析,
   * 但因为 'mark-all-read' 是字面量片段,不会被 :id 误捕,所以两者顺序无所谓;
   * 但为防御性起见,这里把字面量路由集中前置,把 :id 路由置后.
   */
  @UseGuards(JwtAuthGuard)
  @Post('mark-all-read-v2')
  async markAllReadAlias(@CurrentUser() user: AuthUser) {
    // 别名:与既有 mark-all-read 等价,前端不需要切换,此别名仅用于自检
    return this.svc.markAllRead(user.tenantId, user.userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/mark-read')
  async markOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.markRead(user.tenantId, user.userId, [id]);
  }

  // ─────────── 鉴权辅助 ───────────

  private async resolveUserOrThrow(req: any, tokenFromQuery?: string): Promise<AuthUser> {
    // 1) 已经被 JwtAuthGuard 处理过(可能挂在外层中间件) → req.user 已就位
    if (req.user?.userId && req.user?.tenantId) {
      return req.user as AuthUser;
    }

    // 2) Header
    let token: string | undefined;
    const auth = req.headers?.authorization;
    if (auth && typeof auth === 'string' && auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }

    // 3) Query fallback (EventSource only)
    if (!token && tokenFromQuery) {
      token = tokenFromQuery;
    }

    if (!token) {
      throw new UnauthorizedException('missing token');
    }

    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(token, {
        secret: process.env.JWT_SECRET || 'dev-secret-change-me',
      });
    } catch {
      throw new UnauthorizedException('invalid token');
    }

    if (!payload?.sub || !payload?.tenant_id) {
      throw new UnauthorizedException('malformed token');
    }

    return {
      userId: String(payload.sub),
      tenantId: String(payload.tenant_id),
      email: payload.email,
    };
  }
}
