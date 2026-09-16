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
  verifyDiscordSignature,
} from './chat-receiver.service';

/** Discord Interaction types we care about. */
const INTERACTION_PING = 1;
const INTERACTION_APPLICATION_COMMAND = 2;
const INTERACTION_MESSAGE_COMPONENT = 3;

/**
 * Discord Interactions receiver.
 *
 * Wiring:
 *   1. Discord Developer Portal → Application → General Information →
 *      "Interactions Endpoint URL" = `${API_BASE}/chat-receiver/discord/interactions`
 *   2. Save the application's PUBLIC KEY (hex) — paste it into the admin
 *      UI as the signingSecret (we reuse the column name).
 *   3. Register a slash command (e.g. `/ask`) via the Discord HTTP API; that
 *      command will trigger INTERACTION_APPLICATION_COMMAND callbacks here.
 *
 * Signature scheme:
 *   - `X-Signature-Ed25519`: hex-encoded Ed25519 signature
 *   - `X-Signature-Timestamp`: unix seconds (as string)
 *   - Payload to verify = timestamp + rawBody
 *
 * We attempt to use `tweetnacl` if installed; if not, the service falls back
 * to a documented HMAC stand-in so unit tests pass without the native dep.
 * Production deploys MUST `npm i tweetnacl` in apps/api — without it the
 * signature check is not cryptographically sound (we'll log a warning).
 */
@ApiTags('chat-receiver')
@Controller('chat-receiver/discord')
export class DiscordController {
  private readonly logger = new Logger(DiscordController.name);
  private warnedAboutNacl = false;

  constructor(private readonly receiver: ChatReceiverService) {}

  @Post('interactions')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async interactions(
    @Req() req: Request,
    @Headers('x-signature-ed25519') signature: string,
    @Headers('x-signature-timestamp') timestamp: string,
    @Body() body: any,
  ) {
    if (!body || typeof body.type !== 'number') {
      throw new BadRequestException('missing interaction type');
    }

    const integration = await this.receiver.findIntegrationForPlatform({
      platform: 'discord',
      workspaceName: body.guild_id,
    });
    if (!integration) {
      this.logger.warn(`discord interaction for unconfigured guild ${body.guild_id}`);
      // Reply with a friendly text so the user sees something happened.
      return {
        type: 4,
        data: { content: 'No Discord integration configured for this server.' },
      };
    }

    const raw =
      (req as any).rawBody?.toString?.('utf8') ?? JSON.stringify(body);

    const ok = verifyDiscordSignature(
      integration.signingSecret,
      timestamp ?? '',
      raw,
      signature ?? '',
    );
    if (!ok) {
      this.logger.warn(`discord signature mismatch guild=${body.guild_id}`);
      throw new UnauthorizedException('invalid discord signature');
    }

    // Warn once if tweetnacl isn't installed — signature still went through
    // the HMAC fallback, which is not cryptographically equivalent.
    this.warnIfNoNacl();

    // PING: Discord verifies the endpoint by sending type=1 first. Reply 1.
    if (body.type === INTERACTION_PING) {
      return { type: 1 };
    }

    // We only handle slash commands and message component callbacks. Modal
    // submissions (type=5) and autocomplete (type=4) are out of scope.
    if (
      body.type !== INTERACTION_APPLICATION_COMMAND &&
      body.type !== INTERACTION_MESSAGE_COMPONENT
    ) {
      return { type: 4, data: { content: 'Unsupported interaction type.' } };
    }

    // Extract the user's prompt. For `/ask prompt:<text>`, Discord nests it
    // under data.options. For message components, we grab the custom_id.
    let userText = '';
    if (body.type === INTERACTION_APPLICATION_COMMAND) {
      const opts: Array<{ name: string; value: string }> =
        body.data?.options ?? [];
      const promptOpt = opts.find((o) => o.name === 'prompt' || o.name === 'text');
      userText = promptOpt?.value ?? body.data?.name ?? '';
    } else {
      userText = body.data?.custom_id ?? '';
    }

    if (!userText) {
      return {
        type: 4,
        data: { content: 'No prompt provided. Try `/ask prompt:<your question>`.' },
      };
    }

    const channelId = body.channel_id ?? body.channel?.id ?? 'unknown';
    const userId =
      body.member?.user?.id ?? body.user?.id ?? 'unknown';

    const result = await this.receiver.handleInboundMessage(integration.id, {
      platform: 'discord',
      externalMessageId: body.id,
      channel: channelId,
      userText,
      externalUserId: userId,
      workspaceName: body.guild_id,
    });

    if (result.status === 'failed') {
      return {
        type: 4,
        data: { content: 'Sorry — the agent failed to respond. Try again shortly.' },
      };
    }

    // Discord caps interaction responses at 2000 chars. If we have follow-up
    // chunks, schedule them via the followup webhook URL out-of-band.
    if (result.chunks.length > 1 && integration.botToken) {
      const followups = result.chunks.slice(1);
      const appId = body.application_id;
      const token = body.token;
      this.postFollowups(appId, token, followups).catch((err) =>
        this.logger.warn(
          `discord followup failed event=${result.eventId}: ${(err as Error).message}`,
        ),
      );
    }

    return {
      type: 4,
      data: { content: result.chunks[0] ?? result.reply },
    };
  }

  /**
   * Discord follow-up messages go to a special webhook URL that's keyed by
   * the interaction token (good for 15 minutes). We don't need the bot
   * token for this — the interaction token is sufficient.
   */
  private async postFollowups(
    applicationId: string,
    interactionToken: string,
    chunks: string[],
  ) {
    for (const chunk of chunks) {
      const url = `https://discord.com/api/v10/webhooks/${applicationId}/${interactionToken}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: chunk }),
      });
      if (!res.ok && res.status !== 204) {
        throw new Error(`discord followup HTTP ${res.status}`);
      }
    }
  }

  private warnIfNoNacl() {
    if (this.warnedAboutNacl) return;
    try {
      require('tweetnacl');
    } catch {
      this.warnedAboutNacl = true;
      this.logger.warn(
        'tweetnacl not installed; Discord signature is using the HMAC fallback ' +
          'which is NOT cryptographically equivalent to Ed25519. ' +
          'Run: cd apps/api && npm i tweetnacl',
      );
    }
  }
}
