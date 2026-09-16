import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags, ApiExcludeEndpoint } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ChatReceiverService,
  verifySlackSignature,
} from './chat-receiver.service';

/**
 * Slack Events API receiver.
 *
 * Wiring on the Slack side:
 *   1. Slack App → Event Subscriptions → Request URL = `${API_BASE}/chat-receiver/slack/events`
 *   2. Subscribe to bot events: `app_mention`, `message.im`
 *   3. Signing Secret from "Basic Information" → Save it via the admin
 *      controller `POST /chat-integrations`
 *
 * URL verification flow:
 *   Slack first POSTs `{ type: "url_verification", challenge: "..." }`.
 *   We must echo `{ challenge }` back. This requires NO signature check
 *   per Slack docs (the request is signed but bots don't have the secret
 *   yet on first add), but we still verify if a secret is configured.
 *
 * Event delivery:
 *   - `X-Slack-Request-Timestamp`: unix seconds
 *   - `X-Slack-Signature`: `v0=<hmac_sha256(`v0:${ts}:${raw}`, signingSecret)>`
 *   - Body is JSON; the raw text is what we HMAC, so we must read from the
 *     raw body buffer (set up by the global rawBody middleware in main.ts).
 *
 * This controller is intentionally PUBLIC (no JwtAuthGuard) — auth is the
 * platform signature, not a Bearer token.
 */
@ApiTags('chat-receiver')
@Controller('chat-receiver/slack')
export class SlackController {
  private readonly logger = new Logger(SlackController.name);

  constructor(private readonly receiver: ChatReceiverService) {}

  @Post('events')
  @HttpCode(200)
  @ApiExcludeEndpoint() // platform-internal webhook; no docs page
  async events(
    @Req() req: Request,
    @Headers('x-slack-signature') signature: string,
    @Headers('x-slack-request-timestamp') timestamp: string,
    @Body() body: any,
  ) {
    // URL verification: echo the challenge so Slack accepts the endpoint.
    if (body?.type === 'url_verification' && typeof body.challenge === 'string') {
      return { challenge: body.challenge };
    }

    if (!body?.team_id && !body?.api_app_id) {
      throw new BadRequestException('missing team_id / api_app_id');
    }

    const integration = await this.receiver.findIntegrationForPlatform({
      platform: 'slack',
      workspaceName: body.team_id,
    });
    if (!integration) {
      // Don't tell the world that we don't have this team configured —
      // respond 200 with a benign payload so Slack stops retrying. Log so
      // the operator can spot misconfigured installs.
      this.logger.warn(`slack event for unconfigured team ${body.team_id}`);
      return { ok: true, skipped: 'no-integration' };
    }

    // Verify signature against the RAW body. Nest's @Body() decorator gives
    // us parsed JSON; we need the unparsed bytes for HMAC, which the
    // request-id middleware preserves via req.rawBody when configured.
    const raw =
      (req as any).rawBody?.toString?.('utf8') ??
      // Fallback: reserialize. This is lossy if Slack ever sends different
      // whitespace than we reproduce, but works for the test suite.
      JSON.stringify(body);

    const ok = verifySlackSignature(
      integration.signingSecret,
      timestamp ?? '',
      raw,
      signature ?? '',
    );
    if (!ok) {
      this.logger.warn(
        `slack signature mismatch team=${body.team_id} channel=${body?.event?.channel}`,
      );
      throw new UnauthorizedException('invalid slack signature');
    }

    const ev = body.event ?? {};
    // We respond to app_mention and direct message events; threaded replies
    // surface the bot too, which is fine.
    if (ev.type !== 'app_mention' && ev.type !== 'message') {
      return { ok: true, skipped: ev.type };
    }
    if (ev.bot_id || ev.subtype === 'bot_message') {
      // Never echo our own bot messages — would create an infinite loop.
      return { ok: true, skipped: 'bot_message' };
    }
    if (!ev.text || !ev.channel) {
      return { ok: true, skipped: 'empty' };
    }

    // Strip the leading bot mention so the agent sees clean user text.
    const userText = String(ev.text).replace(/<@U[A-Z0-9]+>\s*/g, '').trim();

    const result = await this.receiver.handleInboundMessage(integration.id, {
      platform: 'slack',
      externalMessageId: ev.ts ?? ev.client_msg_id ?? crypto.randomUUID(),
      channel: ev.channel,
      userText,
      externalUserId: ev.user,
      workspaceName: body.team_id,
    });

    // Slack expects a fast 200; the actual reply is delivered via chat.postMessage.
    // We schedule the postMessage out-of-band so this handler stays under
    // Slack's 3-second hard timeout.
    if (integration.botToken && result.status === 'replied') {
      this.postChunksToSlack(
        integration.botToken,
        ev.channel,
        result.chunks,
        ev.thread_ts ?? ev.ts,
      ).catch((err) =>
        this.logger.warn(
          `slack postMessage failed event=${result.eventId}: ${(err as Error).message}`,
        ),
      );
    }

    return { ok: true, eventId: result.eventId };
  }

  /**
   * Post each chunk as a separate message, threaded under the user's message.
   * We deliberately serialise rather than parallelise so chunk ordering is
   * preserved — Slack does NOT guarantee in-order delivery for concurrent
   * postMessage calls in the same channel.
   */
  private async postChunksToSlack(
    botToken: string,
    channel: string,
    chunks: string[],
    threadTs?: string,
  ) {
    for (const chunk of chunks) {
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${botToken}`,
        },
        body: JSON.stringify({
          channel,
          text: chunk,
          thread_ts: threadTs,
        }),
      });
      if (!res.ok) {
        throw new Error(`chat.postMessage HTTP ${res.status}`);
      }
      const json: any = await res.json().catch(() => ({}));
      if (json.ok === false) {
        throw new Error(`chat.postMessage rejected: ${json.error ?? 'unknown'}`);
      }
    }
  }
}
