import {
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import type { Response } from 'express';
import { AuthUser } from '../../common/current-user.decorator';
import { OpportunityFinderService } from './opportunity-finder.service';
import { OpportunityPipelineBus } from './agentic/pipeline-events';

/**
 * Opportunity Finder SSE 控制器
 *
 * 拆成独立控制器(而非塞进 OpportunityFinderController)的原因:
 *   - 主控制器是 class-level @UseGuards(JwtAuthGuard) — 强制要求 Bearer header.
 *   - 浏览器原生 EventSource 不能加自定义 header,只能用 cookie 或 query string.
 *   - 这里仿照 NotificationSseController 的成熟做法,不挂 class guard,
 *     在方法体内手动验证 token (Bearer header 优先,?access_token= 查询参数兜底).
 *
 * 路由:
 *   GET /api/v1/opportunity-finder/scans/:id/stream
 *     —— 订阅指定扫描的 7 阶段 pipeline 事件流
 *
 * 事件帧格式 (与 Stream B 的 OpportunityPipelineBus 对齐):
 *   event: <stage_name>
 *   data:  <json envelope>
 *
 *   每帧的 JSON envelope 形如 { scanId, tenantId, ts, stage, seq, payload }.
 *
 * 防代理掐连接: 每 15s 写一条 SSE 注释 ":ka <ts>".
 * 连接生命周期: 客户端断开 (req close/error 或 res close/error) → 立刻 unsubscribe.
 */
@ApiTags('opportunity-finder')
@ApiBearerAuth()
@Controller('opportunity-finder')
export class OpportunityFinderSseController {
  private readonly logger = new Logger(OpportunityFinderSseController.name);

  constructor(
    private readonly svc: OpportunityFinderService,
    private readonly jwt: JwtService,
  ) {}

  @Get('scans/:id/stream')
  @ApiOperation({ summary: '订阅扫描 pipeline 事件流 (SSE)' })
  async stream(
    @Req() req: any,
    @Res() res: Response,
    @Param('id', new ParseUUIDPipe()) scanId: string,
    @Query('access_token') tokenFromQuery?: string,
  ) {
    // 1) 鉴权: 优先 Bearer header,fallback 到 ?access_token=
    const user = await this.resolveUserOrThrow(req, tokenFromQuery);

    // 2) 租户校验: 必须确认 scan 属于当前租户后才订阅 bus
    //    (否则相当于让别的租户拿 scanId 偷听管道事件)
    try {
      await this.svc.getScan(user.tenantId, scanId);
    } catch (e) {
      // getScan 抛 NotFoundException → 直接返回 404
      throw new NotFoundException('scan not found');
    }

    // 3) 写 SSE 响应头. Nest 的 @Sse() 装饰器更轻,但我们要主动控制 keepalive +
    //    多事件类型 (event: <name>) + 鉴权失败的早返回,所以手写更直接,与
    //    NotificationSseController 保持一致.
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Nginx
    res.flushHeaders();

    // 连接建立后立刻发一条 ready,客户端确认 channel 活了
    res.write(
      `event: ready\ndata: ${JSON.stringify({
        scanId,
        tenantId: user.tenantId,
        ts: new Date().toISOString(),
      })}\n\n`,
    );

    // 4) 订阅 pipeline bus.
    //    bus.subscribe(scanId, handler) 的契约: 返回 () => void 取消订阅.
    //    每条事件至少含 { event: string, data: any }.
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe = OpportunityPipelineBus.subscribe(scanId, (evt) => {
        if (!evt) return;
        // 守备性: bus 可能广播给多个 scan, 这里再 filter 一次
        try {
          const data = (evt as any).data ?? evt;
          // 强制套上 tenant/scan 信封,防止下游 payload 漏字段
          if (data && typeof data === 'object') {
            if ((data as any).tenantId && (data as any).tenantId !== user.tenantId) {
              return;
            }
            if ((data as any).scanId && (data as any).scanId !== scanId) {
              return;
            }
          }
          const eventName =
            (evt as any).event ?? (data as any)?.stage ?? 'opportunity.event';
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch (writeErr) {
          // 写失败 = 客户端已断, 让 cleanup 兜底
          this.logger.debug?.(
            `SSE write failed for scan ${scanId}: ${(writeErr as Error).message}`,
          );
        }
      });
    } catch (subErr: any) {
      // bus 还没就绪 (e.g. Stream B 尚未部署) — 不让 500 把连接打爆,
      // 而是先关闭这条流,客户端会自然回退到轮询.
      this.logger.warn(
        `OpportunityPipelineBus.subscribe failed for scan ${scanId}: ${subErr?.message ?? subErr}`,
      );
      res.write(
        `event: error\ndata: ${JSON.stringify({
          message: 'pipeline bus unavailable',
        })}\n\n`,
      );
      res.end();
      return;
    }

    // 5) 15s keepalive (SSE 注释行),防 Nginx/CDN 60s 闲置掐连接
    const keepAlive = setInterval(() => {
      try {
        res.write(`: ka ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);

    // 6) 清理: 任意一端断开都收拢资源
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        unsubscribe();
      } catch {
        /* swallow */
      }
      clearInterval(keepAlive);
      try {
        res.end();
      } catch {
        /* swallow */
      }
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  // ─────────── 鉴权辅助 (与 NotificationSseController 完全对齐) ───────────

  private async resolveUserOrThrow(
    req: any,
    tokenFromQuery?: string,
  ): Promise<AuthUser> {
    // 1) 如果外层中间件已经认证,直接复用
    if (req.user?.userId && req.user?.tenantId) {
      return req.user as AuthUser;
    }

    // 2) Header: Authorization: Bearer <jwt>
    let token: string | undefined;
    const auth = req.headers?.authorization;
    if (auth && typeof auth === 'string' && auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }

    // 3) Query fallback (EventSource 专用)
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
