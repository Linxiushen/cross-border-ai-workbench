import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiTokenGuard, RequireScopes } from '../api-token/api-token.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { A2aService } from './a2a.service';
import { A2aSendMessageDto } from './dto/a2a.dto';
import { Quota } from '../../common/quota/quota.decorator';

/**
 * A2A Message + Session controller.
 *
 * Auth: PAT only (ApiTokenGuard). The whole point of A2A is server-to-server,
 * so JWT (which is a browser cookie session) would be the wrong primitive.
 * Scope `agent:converse` mirrors what the SDK requires for /agent/converse —
 * an A2A call is functionally a converse with a different envelope.
 *
 * Route ordering note:
 *   `sessions/recent` MUST be declared before `sessions/:id` — Nest matches
 *   in declaration order and the catch-all would otherwise swallow `recent`.
 *   `sessions/:id/cancel` and `sessions/:id/stream` are nested under :id so
 *   they're naturally distinguished by the trailing segment.
 */
@ApiTags('a2a')
@ApiBearerAuth()
@UseGuards(ApiTokenGuard)
@Controller('a2a')
export class A2aMessageController {
  constructor(private readonly a2a: A2aService) {}

  /**
   * Inbound A2A message — converts the protocol envelope into a converse turn
   * and returns the full assistant reply. Streaming consumers should open
   * /sessions/:id/stream BEFORE posting here.
   *
   * Idempotency: A2A clients are expected to retry on network failure; we
   * recommend they pass a unique `messageId` so a future deduper can short-
   * circuit duplicates. We don't @Idempotent here because the underlying
   * converse already mutates state; a future iteration can add it.
   */
  @Post('messages')
  @RequireScopes('agent:converse')
  @Quota({ target: 'agent.converse' })
  @ApiOperation({ summary: 'Send an A2A message and get the assistant reply.' })
  async sendMessage(
    @CurrentUser() user: AuthUser,
    @Body() dto: A2aSendMessageDto,
  ) {
    if (dto.content?.type !== 'text') {
      throw new BadRequestException(
        `content.type must be 'text' (got ${dto.content?.type ?? 'missing'})`,
      );
    }
    if (!dto.content.text || !dto.content.text.trim()) {
      throw new BadRequestException('content.text must not be empty');
    }
    const result = await this.a2a.sendMessage({
      tenantId: user.tenantId,
      userId: user.userId,
      sessionId: dto.sessionId,
      externalAgentName: dto.agent ?? null,
      text: dto.content.text,
      clientMessageId: dto.messageId,
    });
    return {
      // Echo the client's id when supplied — A2A clients use it to correlate
      // their fire-and-forget calls with the eventual reply. When omitted, we
      // return our internal assistant message id.
      messageId: dto.messageId ?? result.messageId,
      sessionId: result.sessionId,
      status: result.status,
      content: result.content,
    };
  }

  // ───── recent listing (literal route MUST appear before :id) ─────

  @Get('sessions/recent')
  @ApiOperation({ summary: 'List recent A2A sessions for the calling tenant.' })
  async listRecent(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
  ) {
    const n = limit ? Math.max(1, Math.min(parseInt(limit, 10) || 25, 100)) : 25;
    const sessions = await this.a2a.listRecentSessions(user.tenantId, n);
    return { sessions };
  }

  // ───── /sessions/:id endpoints ─────

  @Get('sessions/:id')
  @ApiOperation({ summary: 'Get an A2A session with its full message history.' })
  async getSession(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.a2a.getSession(user.tenantId, id);
  }

  @Post('sessions/:id/cancel')
  @ApiOperation({
    summary: 'Cancel an in-flight A2A session.',
    description:
      'Terminates the underlying converse stream and marks the session canceled. Subsequent messages on the same session id are rejected.',
  })
  async cancelSession(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.a2a.cancelSession(user.tenantId, id);
  }

  /**
   * SSE stream of agent events for a session. Mirrors the shape of
   * /agent/converse (same AgentEvent JSON in `data:` frames) so clients can
   * reuse one decoder. Keep-alive comments every 15s prevent intermediaries
   * from closing the connection during long tool calls.
   */
  @Get('sessions/:id/stream')
  @ApiOperation({ summary: 'SSE stream of agent events for an A2A session.' })
  async streamSession(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const send = (event: any) => {
      res.write(`data: ${JSON.stringify({ sessionId: id, ...event })}\n\n`);
    };
    const keepAlive = setInterval(() => res.write(`: keepalive\n\n`), 15_000);
    const stream$ = this.a2a.subscribeToSession(user.tenantId, id);
    const sub = stream$.subscribe({
      next: send,
      error: (err) => {
        send({ type: 'tool_error', error: err?.message ?? String(err) });
        clearInterval(keepAlive);
        res.end();
      },
      complete: () => {
        clearInterval(keepAlive);
        res.end();
      },
    });
    res.on('close', () => {
      sub.unsubscribe();
      clearInterval(keepAlive);
    });
  }
}
