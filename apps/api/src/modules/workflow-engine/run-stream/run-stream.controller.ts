import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../../common/prisma.service';
import type { AuthUser } from '../../../common/current-user.decorator';
import { RunEventBus, type RunEvent } from './run-event-bus';

/**
 * Live run-stream SSE — Stream D
 *
 * GET /workflow-engine/runs/:runId/stream
 *
 * Auth: standard Bearer header preferred, with ?access_token=<jwt> query
 * fallback because `EventSource` (browser API) cannot set headers. Mirrors
 * NotificationSseController.
 *
 * Behaviour:
 *  1. Authenticate.
 *  2. Look up the run row scoped to the caller's tenantId — 404 (not 403)
 *     on cross-tenant access to avoid leaking existence of other tenants'
 *     runs.
 *  3. Subscribe to the in-memory RunEventBus for that runId. The bus replays
 *     any buffered events from the last 5 minutes so a late-joining client
 *     can rebuild the Gantt waterfall from "first node" instead of "now".
 *  4. Emit a `ready` frame with the current run snapshot so the client has
 *     something to render before the first executor event lands.
 *  5. Send a `: ka` comment every 15s to keep proxies (Nginx, AWS ALB,
 *     Aliyun SLB) from idling out the connection.
 *
 * Route registration: this controller MUST be declared in the module
 * controllers array BEFORE WorkflowController so Express does not match
 * `GET /workflow-engine/:id` against `/workflow-engine/runs/:runId/stream`.
 * That ordering bug already burned us once on the Stream A controllers.
 */
@ApiTags('workflow-engine')
@ApiBearerAuth()
@Controller('workflow-engine')
export class WorkflowRunStreamController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: RunEventBus,
    private readonly jwt: JwtService,
  ) {}

  @Get('runs/:runId/stream')
  async stream(
    @Req() req: any,
    @Res() res: Response,
    @Param('runId') runId: string,
    @Query('access_token') tokenFromQuery?: string,
  ) {
    const user = await this.resolveUserOrThrow(req, tokenFromQuery);

    // Tenant-scope check FIRST — we want a clean 404 before we start writing
    // SSE headers. If we wrote headers and then 404'd, the client EventSource
    // would loop-reconnect forever instead of surfacing a real error.
    const run = await this.prisma.workflowRun.findUnique({
      where: { id: runId },
      select: {
        id: true,
        tenantId: true,
        workflowId: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        durationMs: true,
        triggeredBy: true,
      },
    });
    if (!run || run.tenantId !== user.tenantId) {
      throw new NotFoundException();
    }

    // Begin SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const write = (event: string, data: unknown) => {
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // socket dead — cleanup handles it
      }
    };

    // ready: gives the client a current snapshot before subscribing
    write('ready', {
      runId: run.id,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      durationMs: run.durationMs,
    });

    // Subscribe — this triggers replay of buffered events synchronously
    const unsubscribe = this.bus.subscribe(runId, (evt: RunEvent) => {
      write(evt.kind, evt);
    });

    // If the run is already terminal at subscribe-time, send an explicit
    // closing event after replay so the client knows not to wait. We keep
    // the connection open briefly to let any late replay events flush.
    const isTerminal =
      run.status === 'succeeded' ||
      run.status === 'failed' ||
      run.status === 'timeout' ||
      run.status === 'canceled';
    if (isTerminal) {
      write('end', { runId, status: run.status, reason: 'already-terminal' });
    }

    const keepAlive = setInterval(() => {
      try {
        res.write(`: ka ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
      }
    }, 15_000);

    const cleanup = () => {
      unsubscribe();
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

  // ─────────── Auth helper (mirrors NotificationSseController) ───────────

  private async resolveUserOrThrow(req: any, tokenFromQuery?: string): Promise<AuthUser> {
    if (req.user?.userId && req.user?.tenantId) {
      return req.user as AuthUser;
    }

    let token: string | undefined;
    const auth = req.headers?.authorization;
    if (auth && typeof auth === 'string' && auth.startsWith('Bearer ')) {
      token = auth.slice(7).trim();
    }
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
