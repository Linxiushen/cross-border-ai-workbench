import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from '../../../common/prisma.service';
import { WorkflowService } from '../workflow.service';

/**
 * WebhookReceiverController — Stream B
 *
 * Internet-facing inbound webhook receiver. **No JWT guard** — callers
 * authenticate by:
 *   1. Possessing a per-trigger random `webhookToken` (looked up via unique
 *      DB index) — confers tenant identity.
 *   2. Optionally HMAC-SHA256 signing the raw body with the trigger's
 *      `hmacSecret`, sent as `X-Neptune-Signature: sha256=<hex>` (constant-
 *      time compared to thwart timing side-channels).
 *
 * Token absence ⇒ 404 (we never reveal whether a token is valid-but-disabled
 * vs nonexistent). Signature mismatch ⇒ 401. Workflow not active ⇒ the
 * underlying runManually call surfaces a 400.
 *
 * Payload composition:
 *   inputs = { body: <json>, query: <map>, headers: <map> }
 *
 * Side effects (best-effort, fire-and-forget):
 *   - Bumps trigger.firedCount + lastFireAt + lastFiredAt.
 *
 * Response: `{ accepted: true, runId? }`. We always return 202-ish semantics
 * even when the executor fails synchronously (we still log the error) so
 * external systems don't retry-storm us; `runId` is only present when the
 * executor returned cleanly.
 *
 * Route ordering: this controller's @Controller prefix is
 * `workflow-engine/hooks`, which has no overlap with WorkflowController's
 * `:id` catchall (`hooks` is a distinct static segment), but we still mount
 * it BEFORE WorkflowController in the module's controllers array to
 * preserve the project-wide ordering invariant.
 */
@ApiTags('workflow-engine-webhooks')
@Controller('workflow-engine/hooks')
export class WebhookReceiverController {
  private readonly logger = new Logger(WebhookReceiverController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowService,
  ) {}

  @Post(':token')
  @ApiOperation({ summary: 'Inbound webhook — fire the workflow attached to :token' })
  async receive(
    @Param('token') token: string,
    @Body() body: any,
    @Query() query: Record<string, string>,
    @Headers() headers: Record<string, string>,
    @Req() req: Request,
  ) {
    if (!token || token.length < 8) {
      throw new BadRequestException('invalid token');
    }

    const trigger = await this.prisma.workflowTrigger.findUnique({
      where: { webhookToken: token },
      include: { workflow: true },
    });
    // Unified 404 — never disclose existence-but-disabled vs nonexistent.
    if (!trigger || !trigger.enabled || !trigger.workflow) {
      throw new NotFoundException();
    }

    // Optional HMAC verification.
    if (trigger.hmacSecret) {
      const provided = headers['x-neptune-signature'] ?? headers['X-Neptune-Signature'];
      if (!provided || typeof provided !== 'string') {
        throw new UnauthorizedException('missing signature');
      }
      const rawBody = pickRawBody(req, body);
      const expected = 'sha256=' + createHmac('sha256', trigger.hmacSecret).update(rawBody).digest('hex');
      if (!safeEqual(provided, expected)) {
        throw new UnauthorizedException('bad signature');
      }
    }

    const inputs = {
      body: body ?? {},
      query: query ?? {},
      headers: sanitizeHeaders(headers ?? {}),
    };

    let runId: string | undefined;
    try {
      const result = await this.workflows.runManually(trigger.workflowId, inputs, {
        triggerKind: 'webhook',
        triggerId: trigger.id,
        triggeredBy: `webhook:${trigger.id}`,
      });
      runId = result?.runId;
    } catch (e: any) {
      this.logger.warn(`webhook fire failed trigger=${trigger.id}: ${e?.message ?? e}`);
      // We still bump the counter below — the trigger DID fire.
    }

    // Best-effort fire bookkeeping. Don't fail the inbound request if this errors.
    try {
      const now = new Date();
      await this.prisma.workflowTrigger.update({
        where: { id: trigger.id },
        data: {
          lastFireAt: now,
          lastFiredAt: now,
          firedCount: { increment: 1 },
        },
      });
    } catch (e: any) {
      this.logger.warn(`failed to bookkeep trigger ${trigger.id}: ${e?.message ?? e}`);
    }

    return { accepted: true, runId };
  }
}

// ─── helpers ────────────────────────────────────────────────────

/**
 * Try the rawBody captured by an upstream raw-body middleware (express.raw,
 * Nest's `bodyParser: { rawBody: true }`, etc). If none exists, fall back to
 * a stable JSON-stringification of the parsed body — callers must use the
 * same form when signing.
 */
function pickRawBody(req: Request, parsed: any): Buffer {
  const raw = (req as any).rawBody;
  if (raw && Buffer.isBuffer(raw)) return raw;
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
  try {
    return Buffer.from(JSON.stringify(parsed ?? {}), 'utf8');
  } catch {
    return Buffer.from('', 'utf8');
  }
}

/** Constant-time string compare; returns false on length mismatch without leaking. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    // still do a fake compare so timing doesn't differ from a mismatch
    try { timingSafeEqual(ab, ab); } catch { /* swallow */ }
    return false;
  }
  return timingSafeEqual(ab, bb);
}

/**
 * Drop hop-by-hop / auth / cookie headers before persisting them into the
 * workflow inputs — they're useless downstream and risk leaking creds into
 * step logs.
 */
function sanitizeHeaders(h: Record<string, any>): Record<string, string> {
  const drop = new Set([
    'authorization',
    'cookie',
    'set-cookie',
    'proxy-authorization',
    'x-neptune-signature',
    'connection',
    'host',
  ]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (drop.has(k.toLowerCase())) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }
  return out;
}
