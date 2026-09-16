import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { McpPatGuard } from './mcp-pat.guard';
import { McpServerService, McpInvokeContext } from './mcp-server.service';

/**
 * McpServerController — public-facing /mcp/* surface.
 *
 * Auth: PAT only. JWT is intentionally NOT accepted here. The whole point of
 * this controller is to let third-party MCP hosts (Claude Desktop, Cursor,
 * one-off agents) plug into Neptune with a single bearer token.
 *
 * Tenant is derived from the token — never from the URL or body — so callers
 * can never escalate to another tenant by editing a request field.
 *
 * Route ordering note: we put concrete routes (`/manifest`, `/tools`,
 * `/invoke`, `/sse`, `/sessions`) before any future catch-all so there is no
 * /:id collision.
 */
@ApiTags('mcp-server')
@ApiBearerAuth()
@Controller('mcp')
@UseGuards(McpPatGuard)
export class McpServerController {
  private readonly logger = new Logger(McpServerController.name);

  constructor(private readonly service: McpServerService) {}

  // ───────────────────────── discovery ─────────────────────────

  @Get('manifest')
  @ApiOperation({
    summary: 'MCP server manifest',
    description:
      'Returns the standards-compliant MCP server manifest (name, version, protocolVersion, capabilities, tools) ' +
      'filtered to what the presenting PAT can access.',
  })
  manifest(@Req() req: Request) {
    const ctx = this.requireCtx(req);
    return this.service.buildManifest(ctx);
  }

  @Get('tools')
  @ApiOperation({
    summary: 'List tools the calling PAT can invoke',
  })
  listTools(@Req() req: Request) {
    const ctx = this.requireCtx(req);
    return { tools: this.service.listTools(ctx) };
  }

  // ───────────────────────── invocation ─────────────────────────

  @Post('invoke')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Invoke a tool exposed by this MCP server',
    description:
      'Body: { tool, args, idempotencyKey? }. The idempotencyKey lets MCP hosts safely retry on network blips ' +
      'without double-billing.',
  })
  async invoke(
    @Req() req: Request,
    @Body() body: { tool: string; args?: any; idempotencyKey?: string },
  ) {
    const ctx = this.requireCtx(req);
    return this.service.invoke(ctx, {
      tool: body?.tool,
      args: body?.args ?? {},
      idempotencyKey: body?.idempotencyKey,
    });
  }

  // ───────────────────────── streaming ─────────────────────────

  /**
   * SSE channel for long-running tool streams.
   *
   * Current behaviour: opens the channel, emits a `ready` event so clients
   * can confirm auth + reachability, then a periodic keepalive comment so
   * intermediaries (Cloudflare etc.) don't kill the connection. Full
   * server-streamed tool invocation is wired through the existing in-app
   * agent runtime; the MCP-host SSE flavour will piggyback once tool
   * execution gains a per-call emit hook in the registry.
   *
   * We keep this endpoint live now so MCP clients that probe for it during
   * capability negotiation don't 404.
   */
  @Get('sse')
  @ApiOperation({ summary: 'SSE channel for streaming MCP events' })
  sse(@Req() req: Request, @Res() res: Response) {
    const ctx = this.requireCtx(req);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (event: string, data: any) => {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    send('ready', {
      tenantId: ctx.tenantId,
      tokenId: ctx.tokenId,
      clientName: ctx.clientName ?? null,
      serverTime: new Date().toISOString(),
    });

    const ping = setInterval(() => {
      // SSE comment lines are ignored by the parser but keep the socket warm.
      res.write(`: keepalive ${Date.now()}\n\n`);
    }, 25_000);

    req.on('close', () => {
      clearInterval(ping);
      try {
        res.end();
      } catch {
        /* socket already closed */
      }
    });
  }

  // ───────────────────────── sessions ─────────────────────────

  @Get('sessions')
  @ApiOperation({ summary: 'Recent MCP sessions for the calling tenant' })
  async sessions(@Req() req: Request, @Query('limit') limit?: string) {
    const ctx = this.requireCtx(req);
    const parsed = limit ? Number(limit) : 25;
    const safe = Number.isFinite(parsed) ? parsed : 25;
    return { sessions: await this.service.recentSessions(ctx.tenantId, safe) };
  }

  // ───────────────────────── helpers ─────────────────────────

  private requireCtx(req: Request): McpInvokeContext {
    // The guard always sets this; if it's missing something has gone wrong
    // upstream (e.g., guard bypassed in a test fixture) — surface clearly.
    const raw = (req as any).mcpContext;
    if (!raw) {
      throw new Error('mcpContext missing — McpPatGuard did not run');
    }
    return raw;
  }
}
