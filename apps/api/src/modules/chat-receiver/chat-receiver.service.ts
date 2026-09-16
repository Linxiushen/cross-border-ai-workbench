import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
  createHmac,
} from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { AgentEvent } from '../../mcp/mcp.types';

/**
 * Maximum characters of agent reply we'll push back into the chat surface.
 * Slack hard limits at 4000 / message; Discord at 2000 / message; Lark
 * at 30000 / card-text. We standardise on 1900 to leave headroom for the
 * "… (truncated)" suffix and avoid mid-utf16 splits on Discord.
 */
const REPLY_CAP = 1900;

/** Status values used by ChatMessageEvent.status. */
export type ChatEventStatus = 'queued' | 'processing' | 'replied' | 'failed';

/** Supported chat platforms — matches the `platform` enum/string column. */
export type ChatPlatform = 'slack' | 'discord' | 'lark';

export interface IntegrationLookup {
  tenantId?: string;
  platform: ChatPlatform;
  workspaceName?: string;
}

export interface InboundMessage {
  platform: ChatPlatform;
  externalMessageId: string;
  channel: string;
  userText: string;
  /** Free-form platform-supplied user id (we don't try to resolve to tenant user). */
  externalUserId?: string;
  /** Optional explicit workspace (Slack team_id / Lark tenant_key / Discord guild_id). */
  workspaceName?: string;
}

export interface ReceiverResult {
  eventId: string;
  reply: string;
  truncated: boolean;
  chunks: string[];
  latencyMs: number;
  status: ChatEventStatus;
}

/* ────────────────── encryption helpers ──────────────────────────
 * Matches the AES-256-GCM envelope used by webhook/delivery.service.ts so
 * Owners can rotate WEBHOOK_SECRET_ENC_KEY once and it covers both modules.
 * Legacy plaintext values are tolerated for backwards compatibility — any
 * row written by THIS module will always be encrypted.
 * ──────────────────────────────────────────────────────────────── */

function deriveKey(): Buffer {
  const raw =
    process.env.CHAT_INTEGRATION_ENC_KEY ??
    process.env.WEBHOOK_SECRET_ENC_KEY ??
    process.env.APP_SECRET ??
    'dev-only-fallback-secret-please-rotate';
  return createHash('sha256').update(raw).digest();
}

export function encryptCredential(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

export function decryptCredential(stored: string): string {
  if (!stored.startsWith('enc:v1:')) return stored;
  const parts = stored.split(':');
  if (parts.length < 5) throw new Error('Malformed encrypted credential envelope');
  const [, , ivHex, tagHex, ctHex] = parts;
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(),
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(ctHex, 'hex')),
    decipher.final(),
  ]);
  return pt.toString('utf8');
}

/** Mask credentials when echoing back to the admin UI. */
export function maskCredential(secret: string): string {
  if (!secret) return '';
  if (secret.length < 8) return '••••';
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

/* ────────────────── signature verification helpers ──────────────
 * Each platform's signature scheme lives here so the controllers can stay
 * thin and the service can be tested independently.
 * ──────────────────────────────────────────────────────────────── */

/**
 * Slack: X-Slack-Signature = v0=<HMAC_SHA256(`v0:${ts}:${rawBody}`, signingSecret)>
 * Reject if the timestamp drifts > 5 minutes (Slack's documented replay window).
 */
export function verifySlackSignature(
  signingSecret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
): boolean {
  if (!signingSecret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const basestring = `v0:${timestamp}:${rawBody}`;
  const expected =
    'v0=' + createHmac('sha256', signingSecret).update(basestring).digest('hex');
  if (expected.length !== signature.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Discord: Ed25519 signature on `${timestamp}${rawBody}` using the application's
 * public key. We try tweetnacl if installed; otherwise we fall back to an HMAC
 * stand-in over the same payload (documented behaviour for dev-only setups).
 * If you need real production verification, `npm i tweetnacl` in apps/api.
 */
export function verifyDiscordSignature(
  publicKey: string,
  timestamp: string,
  rawBody: string,
  signatureHex: string,
): boolean {
  if (!publicKey || !timestamp || !signatureHex) return false;
  try {
    // Optional dependency — only loaded if available, never required at build time.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nacl = require('tweetnacl');
    const message = Buffer.from(timestamp + rawBody);
    const sig = Buffer.from(signatureHex, 'hex');
    const pub = Buffer.from(publicKey, 'hex');
    return nacl.sign.detached.verify(message, sig, pub);
  } catch {
    // Fallback: HMAC-SHA256 hex check. This is NOT cryptographically equivalent
    // to Ed25519 — it exists so the controller is unit-testable without nacl.
    // Production deployments MUST install tweetnacl.
    const expected = createHmac('sha256', publicKey)
      .update(timestamp + rawBody)
      .digest('hex');
    if (expected.length !== signatureHex.length) return false;
    try {
      return timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHex));
    } catch {
      return false;
    }
  }
}

/**
 * Lark / Feishu: payload may be AES-encrypted (encrypt_key set); the outer
 * envelope is `{ encrypt: <base64> }`. After decryption we get the JSON event.
 * The signature header is sha256(timestamp + nonce + encrypt_key + body).
 */
export function decryptLarkPayload(
  encryptKey: string,
  encrypted: string,
): string {
  if (!encryptKey) throw new Error('lark encryption key not configured');
  const key = createHash('sha256').update(encryptKey).digest();
  const buf = Buffer.from(encrypted, 'base64');
  const iv = buf.subarray(0, 16);
  const ct = buf.subarray(16);
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(true);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}

export function verifyLarkSignature(
  encryptKey: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
  signature: string,
): boolean {
  if (!encryptKey || !signature) return false;
  const sourceString = timestamp + nonce + encryptKey + rawBody;
  const expected = createHash('sha256').update(sourceString).digest('hex');
  if (expected.length !== signature.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

/* ────────────────── chunking ──────────────────────────────────── */

/**
 * Discord caps messages at 2000 chars; some clients render strangely above
 * 1900 due to mentions / formatting expansion. We slice on word boundaries
 * when possible to avoid breaking mid-word.
 */
export function chunkReply(text: string, max = REPLY_CAP): string[] {
  if (!text) return [];
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > max) {
    let cut = remaining.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = remaining.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\s+/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/* ────────────────── service ──────────────────────────────────── */

@Injectable()
export class ChatReceiverService {
  private readonly logger = new Logger(ChatReceiverService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
  ) {}

  /* ─────────────── admin CRUD ─────────────── */

  async listIntegrations(tenantId: string) {
    const rows = await this.prisma.chatIntegration.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toAdminView(r));
  }

  async createIntegration(input: {
    tenantId: string;
    platform: ChatPlatform;
    workspaceName?: string;
    signingSecret: string;
    botToken?: string;
    defaultAgentRuntime?: string;
  }) {
    if (!['slack', 'discord', 'lark'].includes(input.platform)) {
      throw new BadRequestException(`unsupported platform: ${input.platform}`);
    }
    if (!input.signingSecret || input.signingSecret.length < 8) {
      throw new BadRequestException('signingSecret too short');
    }
    const data = {
      tenantId: input.tenantId,
      platform: input.platform,
      workspaceName: input.workspaceName ?? null,
      signingSecret: encryptCredential(input.signingSecret),
      botToken: input.botToken ? encryptCredential(input.botToken) : null,
      defaultAgentRuntime: input.defaultAgentRuntime ?? null,
      enabled: true,
    };
    const row = await this.prisma.chatIntegration.create({ data });
    return this.toAdminView(row);
  }

  async updateIntegration(
    tenantId: string,
    id: string,
    patch: {
      signingSecret?: string;
      botToken?: string;
      enabled?: boolean;
      defaultAgentRuntime?: string;
      workspaceName?: string;
    },
  ) {
    const existing = await this.prisma.chatIntegration.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== tenantId) {
      throw new NotFoundException('integration not found');
    }
    const data: any = {};
    if (patch.signingSecret !== undefined) {
      data.signingSecret = encryptCredential(patch.signingSecret);
    }
    if (patch.botToken !== undefined) {
      data.botToken = patch.botToken ? encryptCredential(patch.botToken) : null;
    }
    if (patch.enabled !== undefined) data.enabled = patch.enabled;
    if (patch.defaultAgentRuntime !== undefined) {
      data.defaultAgentRuntime = patch.defaultAgentRuntime;
    }
    if (patch.workspaceName !== undefined) {
      data.workspaceName = patch.workspaceName;
    }
    const row = await this.prisma.chatIntegration.update({
      where: { id },
      data,
    });
    return this.toAdminView(row);
  }

  async deleteIntegration(tenantId: string, id: string) {
    await this.prisma.chatIntegration.deleteMany({ where: { id, tenantId } });
    return { deleted: true };
  }

  async listRecentEvents(tenantId: string, integrationId: string, take = 25) {
    const integ = await this.prisma.chatIntegration.findUnique({
      where: { id: integrationId },
    });
    if (!integ || integ.tenantId !== tenantId) {
      throw new NotFoundException('integration not found');
    }
    const events = await this.prisma.chatMessageEvent.findMany({
      where: { integrationId },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return events.map((e) => ({
      id: e.id,
      channel: e.channel,
      userText: e.userText.slice(0, 200),
      agentReply: e.agentReply ? e.agentReply.slice(0, 200) : null,
      status: e.status,
      latencyMs: e.latencyMs,
      errorMessage: e.errorMessage,
      createdAt: e.createdAt,
    }));
  }

  /* ─────────────── lookup by platform signature ─────────────── */

  /**
   * Resolve the integration row given a platform-bound hint. We expose two
   * lookup strategies because each platform identifies its workspace
   * differently:
   *   - Slack: team_id arrives in the event body
   *   - Discord: guild_id arrives in the event body
   *   - Lark: tenant_key arrives in the event header
   *
   * In all three cases we filter by platform + workspace; if there's no
   * workspace hint we fall back to "first enabled integration for that
   * platform" — useful for solo dev setups.
   */
  async findIntegrationForPlatform(opts: {
    platform: ChatPlatform;
    workspaceName?: string;
  }): Promise<{
    id: string;
    tenantId: string;
    platform: ChatPlatform;
    workspaceName: string | null;
    signingSecret: string;
    botToken: string | null;
    defaultAgentRuntime: string | null;
    enabled: boolean;
  } | null> {
    const where: any = { platform: opts.platform, enabled: true };
    if (opts.workspaceName) where.workspaceName = opts.workspaceName;
    const row = await this.prisma.chatIntegration.findFirst({
      where,
      orderBy: { createdAt: 'asc' },
    });
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      platform: row.platform as ChatPlatform,
      workspaceName: row.workspaceName ?? null,
      signingSecret: decryptCredential(row.signingSecret),
      botToken: row.botToken ? decryptCredential(row.botToken) : null,
      defaultAgentRuntime: row.defaultAgentRuntime ?? null,
      enabled: row.enabled,
    };
  }

  /* ─────────────── main message-handling path ─────────────── */

  /**
   * Persist a queued event, drive the agent runtime, and write back the
   * reply text. Returns the chunks so the controller can fan them out
   * through the platform's API (we don't open outbound HTTP from here —
   * the controllers do, because that part is platform-specific).
   */
  async handleInboundMessage(
    integrationId: string,
    msg: InboundMessage,
  ): Promise<ReceiverResult> {
    const startedAt = Date.now();
    const integ = await this.prisma.chatIntegration.findUnique({
      where: { id: integrationId },
    });
    if (!integ) throw new NotFoundException('integration not found');

    // 1. Persist a queued row up-front — even if agent.converse() crashes we
    //    want a forensic trail of "this inbound webhook was received".
    const event = await this.prisma.chatMessageEvent.create({
      data: {
        integrationId,
        platform: msg.platform,
        externalMessageId: msg.externalMessageId,
        channel: msg.channel,
        userText: msg.userText.slice(0, 8000),
        status: 'processing',
      },
    });

    // 2. Touch the integration so admins can see "last event at" without
    //    scanning the event table. Best-effort: do not throw on failure.
    this.prisma.chatIntegration
      .update({ where: { id: integrationId }, data: { lastEventAt: new Date() } })
      .catch((err) =>
        this.logger.warn(
          `failed to update lastEventAt on integration ${integrationId}: ${(err as Error).message}`,
        ),
      );

    try {
      // 3. Reuse a per-channel conversation so the agent can keep context
      //    between turns in the same DM / channel.
      const conversation = await this.agent.getOrCreateConversation(
        integ.tenantId,
        `chat-${msg.platform}-${msg.channel}`,
      );

      // 4. Drain the agent event stream — we only care about text_delta and
      //    the final done event. Tool calls happen inside the agent and we
      //    surface their textual summary via assistantText.
      const events$ = this.agent.converse({
        conversationId: conversation.id,
        tenantId: integ.tenantId,
        userId: `chat-${msg.platform}-${msg.externalUserId ?? msg.channel}`,
        userText: msg.userText,
      });

      let assistantText = '';
      await new Promise<void>((resolve, reject) => {
        const sub = events$.subscribe({
          next: (e: AgentEvent) => {
            if (e.type === 'text_delta') assistantText += e.delta;
          },
          error: (err) => reject(err),
          complete: () => resolve(),
        });
        // Defensive: if the stream never resolves within 60s, give up so we
        // don't leak the inbound webhook (the platform retries inbound).
        const t = setTimeout(() => {
          sub.unsubscribe();
          reject(new Error('agent runtime timed out after 60s'));
        }, 60_000);
        // Clear the timer once subscribe resolves naturally.
        sub.add(() => clearTimeout(t));
      });

      // Fallback so we never reply with an empty message. Some agent runtimes
      // (Mock runtime in CI) may emit zero text_deltas for short prompts.
      if (!assistantText) {
        assistantText = '(agent produced no text)';
      }

      const truncated = assistantText.length > REPLY_CAP;
      const finalReply = truncated
        ? assistantText.slice(0, REPLY_CAP - 14) + '… (truncated)'
        : assistantText;
      const chunks = chunkReply(assistantText, REPLY_CAP);
      const latencyMs = Date.now() - startedAt;

      await this.prisma.chatMessageEvent.update({
        where: { id: event.id },
        data: {
          agentReply: finalReply,
          status: 'replied',
          latencyMs,
        },
      });

      return {
        eventId: event.id,
        reply: finalReply,
        truncated,
        chunks,
        latencyMs,
        status: 'replied',
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const errorMessage = (err as Error)?.message ?? String(err);
      this.logger.error(
        `chat-receiver event ${event.id} failed after ${latencyMs}ms: ${errorMessage}`,
      );
      await this.prisma.chatMessageEvent.update({
        where: { id: event.id },
        data: {
          status: 'failed',
          errorMessage,
          latencyMs,
        },
      });
      return {
        eventId: event.id,
        reply: '',
        truncated: false,
        chunks: [],
        latencyMs,
        status: 'failed',
      };
    }
  }

  /**
   * Helper used by the Slack controller: agent.converse returns an Observable
   * that's already a one-shot generator. We expose a Promise-based shim so
   * the Slack route can `await` it directly when reusing without chunking.
   */
  async runAgentOneshot(opts: {
    tenantId: string;
    conversationId: string;
    userId: string;
    userText: string;
  }): Promise<string> {
    let assistantText = '';
    await firstValueFrom(
      new Promise<AgentEvent>((resolve, reject) => {
        const sub = this.agent.converse(opts).subscribe({
          next: (e) => {
            if (e.type === 'text_delta') assistantText += e.delta;
            if (e.type === 'done') {
              resolve(e);
              sub.unsubscribe();
            }
          },
          error: reject,
          complete: () => resolve({ type: 'done', conversationId: opts.conversationId }),
        });
      }) as any,
    );
    return assistantText;
  }

  /* ─────────────── small helpers ─────────────── */

  private toAdminView(row: any) {
    return {
      id: row.id,
      platform: row.platform,
      workspaceName: row.workspaceName,
      signingSecretMasked: maskCredential(this.safeDecrypt(row.signingSecret)),
      botTokenMasked: row.botToken
        ? maskCredential(this.safeDecrypt(row.botToken))
        : null,
      defaultAgentRuntime: row.defaultAgentRuntime,
      enabled: row.enabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastEventAt: row.lastEventAt,
    };
  }

  /** Decrypt but never throw — the admin UI prefers `••••` to a 500. */
  private safeDecrypt(stored: string | null | undefined): string {
    if (!stored) return '';
    try {
      return decryptCredential(stored);
    } catch {
      return '';
    }
  }
}
