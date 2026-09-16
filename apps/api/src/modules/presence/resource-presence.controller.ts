import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ResourcePresenceService } from './resource-presence.service';

const ALLOWED_RESOURCE_TYPES = new Set(['workflow', 'prompt', 'scan']);

function assertResourceType(t: string | undefined): asserts t is string {
  if (!t || !ALLOWED_RESOURCE_TYPES.has(t)) {
    throw new BadRequestException('resourceType must be one of workflow/prompt/scan');
  }
}

interface JoinDto {
  resourceType?: string;
  resourceId?: string;
  sessionId?: string;
}

interface SessionDto {
  sessionId?: string;
}

/**
 * ResourcePresenceController —— "谁在看 / 编辑这个资源" 的 REST + SSE 入口。
 *
 * 路由汇总:
 *   POST /presence/join       { resourceType, resourceId, sessionId } -> 加入 + 当前观察者
 *   POST /presence/heartbeat  { sessionId }                            -> 续约
 *   POST /presence/leave      { sessionId }                            -> 主动离开
 *   GET  /presence/who?resourceType=&resourceId=                       -> 当前观察者列表
 *   GET  /presence/stream?resourceType=&resourceId=&access_token=      -> SSE 流（join/leave/heartbeat）
 *
 * SessionId:
 *   由前端用 crypto.randomUUID() 生成，每个 tab 一份，DB 上有 @@unique。
 *   多个 tab 显示多份头像是有意的 —— 让用户看出"对方开了两个 tab"。
 */
@ApiTags('presence')
@ApiBearerAuth()
@Controller('presence')
export class ResourcePresenceController {
  constructor(
    private readonly svc: ResourcePresenceService,
    private readonly jwt: JwtService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Post('join')
  async join(@CurrentUser() user: AuthUser, @Body() body: JoinDto) {
    assertResourceType(body.resourceType);
    if (!body.resourceId) throw new BadRequestException('resourceId required');
    if (!body.sessionId) throw new BadRequestException('sessionId required');

    const { viewers } = await this.svc.join({
      tenantId: user.tenantId,
      userId: user.userId,
      userEmail: user.email,
      resourceType: body.resourceType,
      resourceId: body.resourceId,
      sessionId: body.sessionId,
    });
    return {
      sessionId: body.sessionId,
      viewers: viewers.map(serializeViewer),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('heartbeat')
  async heartbeat(@CurrentUser() user: AuthUser, @Body() body: SessionDto) {
    if (!body.sessionId) throw new BadRequestException('sessionId required');
    return this.svc.heartbeat({ tenantId: user.tenantId, sessionId: body.sessionId });
  }

  @UseGuards(JwtAuthGuard)
  @Post('leave')
  async leave(@CurrentUser() user: AuthUser, @Body() body: SessionDto) {
    if (!body.sessionId) throw new BadRequestException('sessionId required');
    return this.svc.leave({ tenantId: user.tenantId, sessionId: body.sessionId });
  }

  @UseGuards(JwtAuthGuard)
  @Get('who')
  async who(
    @CurrentUser() user: AuthUser,
    @Query('resourceType') resourceType?: string,
    @Query('resourceId') resourceId?: string,
  ) {
    assertResourceType(resourceType);
    if (!resourceId) throw new BadRequestException('resourceId required');
    const viewers = await this.svc.listViewers(user.tenantId, resourceType, resourceId);
    return { viewers: viewers.map(serializeViewer) };
  }

  /**
   * SSE 流 —— 浏览器 EventSource 不能加 header，所以同时支持 ?access_token=
   * 兜底。15s 一次 keepalive 防止反代掐连接。
   */
  @Get('stream')
  async stream(
    @Req() req: any,
    @Res() res: Response,
    @Query('resourceType') resourceType?: string,
    @Query('resourceId') resourceId?: string,
    @Query('access_token') tokenFromQuery?: string,
  ) {
    assertResourceType(resourceType);
    if (!resourceId) throw new BadRequestException('resourceId required');
    const user = await this.resolveUserOrThrow(req, tokenFromQuery);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // 初始 snapshot
    res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
    try {
      const viewers = await this.svc.listViewers(user.tenantId, resourceType, resourceId);
      res.write(
        `event: snapshot\ndata: ${JSON.stringify({ viewers: viewers.map(serializeViewer) })}\n\n`,
      );
    } catch {
      // tolerate
    }

    const unsubscribe = this.svc.subscribe(user.tenantId, resourceType, resourceId, (evt) => {
      try {
        res.write(`event: ${evt.kind}\ndata: ${JSON.stringify(evt)}\n\n`);
      } catch {
        // 连接死了，下次 keepalive 会自爆
      }
    });

    const keepAlive = setInterval(() => {
      try {
        res.write(`: ka ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);

    // 定期触发 stale 清理（同房间访问者多时无害，因为 purgeStale 是按 tenantId+room 的 deleteMany）
    const sweeper = setInterval(() => {
      this.svc.purgeStale(user.tenantId, resourceType, resourceId).catch(() => {});
    }, 20_000);

    const cleanup = () => {
      unsubscribe();
      clearInterval(keepAlive);
      clearInterval(sweeper);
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

  // ─── 鉴权辅助（同 notification-sse 的逻辑） ───
  private async resolveUserOrThrow(req: any, tokenFromQuery?: string): Promise<AuthUser> {
    if (req.user?.userId && req.user?.tenantId) return req.user as AuthUser;

    let token: string | undefined;
    const auth = req.headers?.authorization;
    if (auth && typeof auth === 'string' && auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }
    if (!token && tokenFromQuery) token = tokenFromQuery;
    if (!token) throw new UnauthorizedException('missing token');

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

function serializeViewer(v: {
  sessionId: string;
  userId: string;
  userEmail: string;
  joinedAt: Date;
  lastHeartbeatAt: Date;
}) {
  return {
    sessionId: v.sessionId,
    userId: v.userId,
    userEmail: v.userEmail,
    joinedAt: v.joinedAt.toISOString(),
    lastHeartbeatAt: v.lastHeartbeatAt.toISOString(),
  };
}
