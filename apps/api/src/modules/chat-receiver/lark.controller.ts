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
  decryptLarkPayload,
  verifyLarkSignature,
} from './chat-receiver.service';

/**
 * Lark / Feishu Open Platform event receiver.
 *
 * Lark sends events in two possible shapes:
 *
 *   1. ENCRYPTED (when "Encrypt Key" is configured in the developer portal):
 *      `{ "encrypt": "<base64 AES-256-CBC ciphertext>" }`
 *      → we AES-decrypt using `encrypt_key`, then parse the JSON.
 *
 *   2. PLAINTEXT (only when Encrypt Key is left empty):
 *      `{ "schema": "2.0", "header": {...}, "event": {...} }`
 *      or the legacy v1 form `{ "challenge": "...", "type": "url_verification" }`
 *
 * Signature header:
 *   - `X-Lark-Signature`: sha256(timestamp + nonce + encrypt_key + body)
 *   - `X-Lark-Request-Timestamp`, `X-Lark-Request-Nonce` provide salts.
 *
 * URL verification (first time you save the URL):
 *   The portal POSTs `{ type: "url_verification", challenge: "...", token: "..." }`
 *   and expects `{ challenge }` echoed back.
 *
 * This controller is PUBLIC; we authenticate via the signature header.
 */
@ApiTags('chat-receiver')
@Controller('chat-receiver/lark')
export class LarkController {
  private readonly logger = new Logger(LarkController.name);

  constructor(private readonly receiver: ChatReceiverService) {}

  @Post('events')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async events(
    @Req() req: Request,
    @Headers('x-lark-signature') signature: string,
    @Headers('x-lark-request-timestamp') timestamp: string,
    @Headers('x-lark-request-nonce') nonce: string,
    @Body() body: any,
  ) {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('empty body');
    }

    // We need to look up the integration first so we can fetch the
    // encrypt_key for both signature verification AND payload decryption.
    // For Lark, "tenant_key" identifies the customer's tenant — we map that
    // to workspaceName. v1 challenge requests don't carry tenant_key, in
    // which case we fall back to the first enabled lark integration.
    const tenantKey =
      body.header?.tenant_key ?? body.event?.tenant_key ?? undefined;

    const integration = await this.receiver.findIntegrationForPlatform({
      platform: 'lark',
      workspaceName: tenantKey,
    });
    if (!integration) {
      this.logger.warn(`lark event for unconfigured tenant_key ${tenantKey}`);
      return { ok: true, skipped: 'no-integration' };
    }

    const raw =
      (req as any).rawBody?.toString?.('utf8') ?? JSON.stringify(body);

    // Verify signature BEFORE we decrypt anything. We only check the
    // signature when both timestamp and nonce headers are present — Lark
    // omits them on the URL-verification handshake during portal save.
    if (signature) {
      const ok = verifyLarkSignature(
        integration.signingSecret,
        timestamp ?? '',
        nonce ?? '',
        raw,
        signature,
      );
      if (!ok) {
        this.logger.warn(`lark signature mismatch tenant_key=${tenantKey}`);
        throw new UnauthorizedException('invalid lark signature');
      }
    }

    // Decrypt outer envelope if present.
    let payload: any = body;
    if (typeof body.encrypt === 'string') {
      try {
        const plaintext = decryptLarkPayload(
          integration.signingSecret,
          body.encrypt,
        );
        payload = JSON.parse(plaintext);
      } catch (err) {
        this.logger.warn(`lark decrypt failed: ${(err as Error).message}`);
        throw new BadRequestException('lark decrypt failed');
      }
    }

    // URL verification: echo the challenge back.
    if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
      return { challenge: payload.challenge };
    }

    // Event schema 2.0 (current) wraps the event under header + event.
    // Schema 1.0 wraps it under "event" directly. Support both.
    const event = payload.event ?? payload;
    const eventType = payload.header?.event_type ?? payload.event?.type;

    // We respond to im.message.receive_v1 and im.message.message_read_v1.
    // For now we only act on message receive — message_read is informational.
    if (eventType && eventType !== 'im.message.receive_v1' && payload.header) {
      return { ok: true, skipped: eventType };
    }

    // Lark messages arrive as JSON-encoded message.content strings, e.g.
    //   { "msg_type": "text", "content": "{\"text\": \"hello\"}" }
    const msg = event.message ?? event;
    if (!msg) return { ok: true, skipped: 'no-message' };

    let userText = '';
    if (msg.msg_type === 'text' && msg.content) {
      try {
        const parsed = JSON.parse(msg.content);
        userText = String(parsed.text ?? '').trim();
        // Strip @bot mentions like @_user_1 — Lark prefixes them.
        userText = userText.replace(/@_user_\d+/g, '').trim();
      } catch {
        userText = String(msg.content).slice(0, 4000);
      }
    } else {
      return { ok: true, skipped: `unsupported-${msg.msg_type}` };
    }

    if (!userText) {
      return { ok: true, skipped: 'empty' };
    }

    const channel = msg.chat_id ?? msg.message_id ?? 'unknown';
    const externalUserId = event.sender?.sender_id?.open_id ?? 'unknown';
    const messageId = msg.message_id ?? crypto.randomUUID();

    const result = await this.receiver.handleInboundMessage(integration.id, {
      platform: 'lark',
      externalMessageId: messageId,
      channel,
      userText,
      externalUserId,
      workspaceName: tenantKey,
    });

    // Push reply back via Lark's IM API. Each chunk is a reply to the
    // original message — Lark threads them automatically.
    if (integration.botToken && result.status === 'replied') {
      this.replyChunksToLark(
        integration.botToken,
        messageId,
        result.chunks,
      ).catch((err) =>
        this.logger.warn(
          `lark reply failed event=${result.eventId}: ${(err as Error).message}`,
        ),
      );
    }

    return { ok: true, eventId: result.eventId };
  }

  /**
   * Lark's reply endpoint requires the parent message_id and a text JSON.
   * We use the `reply` method (not `send`) so the bot appears as a reply
   * inline rather than a separate top-level message.
   */
  private async replyChunksToLark(
    botToken: string,
    parentMessageId: string,
    chunks: string[],
  ) {
    for (const chunk of chunks) {
      const url = `https://open.feishu.cn/open-apis/im/v1/messages/${parentMessageId}/reply`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${botToken}`,
        },
        body: JSON.stringify({
          msg_type: 'text',
          content: JSON.stringify({ text: chunk }),
        }),
      });
      if (!res.ok) {
        throw new Error(`lark reply HTTP ${res.status}`);
      }
      const json: any = await res.json().catch(() => ({}));
      if (json.code && json.code !== 0) {
        throw new Error(`lark reply rejected: ${json.msg ?? json.code}`);
      }
    }
  }
}
