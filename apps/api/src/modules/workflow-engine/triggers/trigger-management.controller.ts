import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../../common/prisma.service';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';
import { WorkflowService } from '../workflow.service';
import { EventSubscriberService, workflowEventBus } from './event-subscriber.service';

/**
 * TriggerManagementController — Stream B
 *
 * Per-tenant cross-workflow surface for managing triggers. The simple
 * per-workflow `/workflow-engine/:id/triggers` endpoints on WorkflowController
 * keep working; this controller adds:
 *
 *   GET    /workflow-engine/triggers                — list across all workflows in tenant
 *   POST   /workflow-engine/triggers/:id/rotate     — regenerate webhook token + secret
 *   POST   /workflow-engine/triggers/:id/test-fire  — manually fire (returns runId)
 *   GET    /workflow-engine/triggers/:id/firings    — recent runs from this trigger
 *   PATCH  /workflow-engine/triggers/:id            — enable/disable + edit (eventName, hmacSecret)
 *   DELETE /workflow-engine/triggers/:id            — delete (mirror of per-workflow delete)
 *
 * Route ordering: the prefix `workflow-engine/triggers` is a static segment
 * under `/workflow-engine`, so `@Get(':id')` on WorkflowController would
 * swallow `GET /workflow-engine/triggers` as a workflow lookup if this
 * controller is registered AFTER WorkflowController. The module mounts this
 * one first to keep the static path winning.
 *
 * Within this controller, the bare `@Get()` (list) is declared before any
 * `:id` route so there's no internal collision either.
 */
@ApiTags('workflow-engine-triggers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine/triggers')
export class TriggerManagementController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowService,
    private readonly events: EventSubscriberService,
  ) {}

  /**
   * List every trigger across every workflow in the caller's tenant.
   * Supports optional `?kind=...` and `?enabled=true|false` filters.
   * `hmacSecret` is masked — only its existence is exposed.
   */
  @Get()
  @ApiOperation({ summary: 'List all triggers across workflows in the tenant' })
  async list(
    @CurrentUser() user: AuthUser,
    @Query('kind') kind?: string,
    @Query('enabled') enabled?: string,
  ) {
    const where: any = { workflow: { tenantId: user.tenantId } };
    if (kind) where.kind = kind;
    if (enabled === 'true') where.enabled = true;
    if (enabled === 'false') where.enabled = false;

    const triggers = await this.prisma.workflowTrigger.findMany({
      where,
      include: { workflow: { select: { id: true, name: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return triggers.map(maskTrigger);
  }

  /** Single trigger view (useful for the management drawer). */
  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const t = await this.findOwned(user.tenantId, id);
    return maskTrigger(t);
  }

  /**
   * Toggle enabled, change eventName, or rotate hmacSecret in place. Body
   * is partial: any of { enabled, eventName, hmacSecret, config } may be
   * present. The `webhookToken` cannot be changed here — use
   * `POST :id/rotate` for that, which atomically regenerates both.
   */
  @Patch(':id')
  async patch(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { enabled?: boolean; eventName?: string | null; hmacSecret?: string | null; config?: any },
  ) {
    await this.findOwned(user.tenantId, id);
    const data: any = {};
    if (typeof body.enabled === 'boolean') data.enabled = body.enabled;
    if (body.eventName !== undefined) data.eventName = body.eventName;
    if (body.hmacSecret !== undefined) data.hmacSecret = body.hmacSecret;
    if (body.config !== undefined) data.config = body.config;
    if (Object.keys(data).length === 0) throw new BadRequestException('no fields to update');
    const updated = await this.prisma.workflowTrigger.update({ where: { id }, data });
    return maskTrigger(updated);
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.findOwned(user.tenantId, id);
    await this.prisma.workflowTrigger.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * Regenerate the webhook token + HMAC secret. The old token immediately
   * stops working. Callers must update their integration before invoking
   * (idempotency intentionally NOT provided — rotation is destructive on
   * purpose, often invoked after a leak).
   */
  @Post(':id/rotate')
  @ApiOperation({ summary: 'Rotate webhook token + HMAC secret' })
  async rotate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const t = await this.findOwned(user.tenantId, id);
    if (t.kind !== 'webhook' && t.kind !== 'webhook_inbound') {
      throw new BadRequestException('rotate only applies to webhook triggers');
    }
    const webhookToken = randomBytes(24).toString('hex');
    const hmacSecret = randomBytes(32).toString('hex');
    const updated = await this.prisma.workflowTrigger.update({
      where: { id },
      data: { webhookToken, hmacSecret },
    });
    // Return the full secrets EXACTLY ONCE — list/get endpoints mask them.
    return {
      id: updated.id,
      webhookToken,
      hmacSecret,
      webhookUrl: `/api/v1/workflow-engine/hooks/${webhookToken}`,
    };
  }

  /**
   * Manually fire the trigger. For `kind='webhook'`/`webhook_inbound` we
   * pass the request body as `inputs.body`; for `kind='event'` we re-emit
   * onto the in-process bus so the EventSubscriber treats it like a real
   * event (exercises the full dispatch path); for `kind='cron'`/`manual`
   * we just call runManually directly.
   *
   * Returns the new runId (or, for event-bus mode, the count delivered).
   */
  @Post(':id/test-fire')
  @ApiOperation({ summary: 'Manually fire this trigger as a smoke test' })
  async testFire(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { payload?: any } = {},
  ) {
    const t = await this.findOwned(user.tenantId, id);
    if (!t.enabled) throw new BadRequestException('trigger is disabled');

    if (t.kind === 'event') {
      const eventName = t.eventName ?? ((t.config as any)?.eventName as string | undefined);
      if (!eventName) throw new BadRequestException('event trigger has no eventName');
      // Re-emit through the bus so any sibling triggers also fire — matches prod behaviour.
      workflowEventBus.emit(eventName, { ...(body.payload ?? {}), tenantId: user.tenantId });
      const result = await this.events.dispatch(eventName, { ...(body.payload ?? {}), tenantId: user.tenantId });
      // Bookkeeping handled inside dispatch().
      return { fired: 'event', eventName, delivered: result.delivered };
    }

    const inputs = body.payload && typeof body.payload === 'object' ? body.payload : { body: body.payload };
    const result = await this.workflows.runManually(t.workflowId, inputs, {
      triggerKind: `${t.kind}-test`,
      triggerId: t.id,
      triggeredBy: `test:${user.userId}`,
    });
    const now = new Date();
    await this.prisma.workflowTrigger.update({
      where: { id: t.id },
      data: { lastFireAt: now, lastFiredAt: now, firedCount: { increment: 1 } },
    }).catch(() => undefined);
    return { fired: t.kind, runId: result.runId };
  }

  /**
   * Most-recent runs whose `triggered_by` matches this trigger's id.
   * Cheap join via the trigger-id substring (we encode it into triggeredBy
   * inside WorkflowService.runManually as `<kind>:<triggerId>`).
   */
  @Get(':id/firings')
  @ApiOperation({ summary: 'Recent runs caused by this trigger' })
  async firings(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('limit') limit?: string,
  ) {
    const t = await this.findOwned(user.tenantId, id);
    const take = Math.min(Math.max(parseInt(limit ?? '20', 10) || 20, 1), 200);
    const runs = await this.prisma.workflowRun.findMany({
      where: {
        tenantId: user.tenantId,
        workflowId: t.workflowId,
        triggeredBy: { contains: t.id },
      },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        durationMs: true,
        errorMessage: true,
        createdAt: true,
        triggeredBy: true,
      },
    });
    return {
      trigger: { id: t.id, kind: t.kind, lastFiredAt: t.lastFiredAt ?? t.lastFireAt, firedCount: t.firedCount },
      runs,
    };
  }

  // ─── helpers ──────────────────────────────────────────────────

  private async findOwned(tenantId: string, id: string) {
    const t = await this.prisma.workflowTrigger.findUnique({
      where: { id },
      include: { workflow: { select: { tenantId: true, id: true, name: true, status: true } } },
    });
    if (!t || !t.workflow || t.workflow.tenantId !== tenantId) throw new NotFoundException();
    return t;
  }
}

/**
 * Mask the HMAC secret + webhook token before returning to the client.
 * Tokens get a `lastN` shape (so the UI can show `…3f9b` for identification),
 * secrets are reduced to a boolean.
 */
function maskTrigger(t: any) {
  return {
    id: t.id,
    workflowId: t.workflowId,
    workflow: t.workflow
      ? { id: t.workflow.id, name: t.workflow.name, status: t.workflow.status }
      : undefined,
    kind: t.kind,
    config: t.config,
    enabled: t.enabled,
    eventName: t.eventName ?? null,
    webhookTokenSuffix: t.webhookToken ? String(t.webhookToken).slice(-6) : null,
    hasHmacSecret: !!t.hmacSecret,
    lastFireAt: t.lastFireAt ?? null,
    lastFiredAt: t.lastFiredAt ?? t.lastFireAt ?? null,
    nextFireAt: t.nextFireAt ?? null,
    firedCount: t.firedCount ?? 0,
    createdAt: t.createdAt,
  };
}
