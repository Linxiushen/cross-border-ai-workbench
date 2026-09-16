import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { PrismaService } from '../../../common/prisma.service';
import { WorkflowService } from '../workflow.service';

/**
 * EventSubscriberService — Stream B
 *
 * Listens to a process-wide Node EventEmitter (`workflowEventBus`) and
 * dispatches matching `kind='event'` WorkflowTriggers when one of the
 * known business events fires.
 *
 * Why a singleton EventEmitter and not `@nestjs/event-emitter`?
 *   - The project already uses raw `node:events` in two other services
 *     (signal-bus, presence). Adding `@nestjs/event-emitter` would pull a
 *     new dep + a new global module just to wrap something the runtime
 *     already provides.
 *   - The bus is exported so other modules can `import { workflowEventBus }`
 *     and `workflowEventBus.emit('opportunity.scan.done', { tenantId, ... })`
 *     without a service injection — useful from background tasks /
 *     pipeline-emitters that already own their own emitter chain.
 *
 * Supported event names (publisher must include `tenantId` in the payload
 * if multi-tenant filtering matters; otherwise ALL enabled triggers across
 * tenants fire — by design, for fan-out semantics):
 *   - opportunity.scan.done
 *   - review.created
 *   - order.placed
 *   - notification.created
 *
 * Match rule for each emitted event:
 *   triggers where (
 *     enabled = true
 *     AND kind = 'event'
 *     AND (eventName = <emitted name> OR config.eventName = <emitted name>)
 *     AND (no tenant filter OR config.tenantId === payload.tenantId)
 *   )
 *
 * Dispatch is fire-and-forget. Each trigger gets its own try/catch so a
 * single failing workflow doesn't block fan-out.
 */

const KNOWN_EVENTS = [
  'opportunity.scan.done',
  'review.created',
  'order.placed',
  'notification.created',
] as const;
export type WorkflowBusEventName = (typeof KNOWN_EVENTS)[number];

/**
 * Process-wide singleton event bus. Other modules can `emit` into it
 * (e.g. the opportunity pipeline calls
 * `workflowEventBus.emit('opportunity.scan.done', payload)` on completion).
 *
 * MaxListeners is bumped to 1000 because every trigger registration adds a
 * listener-per-event-name behind the scenes (we register N event names on
 * boot, not per-trigger).
 */
export const workflowEventBus: EventEmitter = (() => {
  const g = globalThis as any;
  if (g.__neptune_workflow_event_bus__) return g.__neptune_workflow_event_bus__ as EventEmitter;
  const bus = new EventEmitter();
  bus.setMaxListeners(1000);
  g.__neptune_workflow_event_bus__ = bus;
  return bus;
})();

@Injectable()
export class EventSubscriberService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventSubscriberService.name);
  private readonly bus = workflowEventBus;
  private readonly handlers = new Map<string, (payload: any) => void>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowService,
  ) {}

  onModuleInit() {
    for (const name of KNOWN_EVENTS) {
      const fn = (payload: any) => {
        this.dispatch(name, payload).catch((e) =>
          this.logger.warn(`event ${name} dispatch failed: ${e?.message ?? e}`),
        );
      };
      this.handlers.set(name, fn);
      this.bus.on(name, fn);
    }
    this.logger.log(`subscribed to ${KNOWN_EVENTS.length} workflow event names`);
  }

  onModuleDestroy() {
    for (const [name, fn] of this.handlers.entries()) {
      this.bus.off(name, fn);
    }
    this.handlers.clear();
  }

  /**
   * Look up enabled event-triggers for `eventName`, then fire each in
   * parallel. Tenant filtering is OPTIONAL: when the payload carries a
   * `tenantId`, we only fire triggers whose workflow lives in that tenant
   * (so the fan-out doesn't cross tenants). When the payload omits it,
   * we fire to every match (legacy/global events).
   */
  async dispatch(eventName: WorkflowBusEventName | string, payload: any) {
    const payloadTenantId: string | undefined =
      payload && typeof payload === 'object' ? (payload.tenantId as string | undefined) : undefined;

    // Triggers whose dedicated column matches OR whose config.eventName matches.
    // The dedicated column is the canonical path; config-based match is for
    // backward compat with rows stored before the column existed.
    const triggers = await this.prisma.workflowTrigger.findMany({
      where: {
        enabled: true,
        kind: 'event',
        OR: [
          { eventName },
          // Postgres JSON path: config->>'eventName' = $eventName
          { config: { path: ['eventName'], equals: eventName } as any },
        ],
      },
      include: { workflow: true },
      take: 500,
    });

    if (triggers.length === 0) return { delivered: 0 };

    let delivered = 0;
    await Promise.all(
      triggers.map(async (trig) => {
        if (!trig.workflow || trig.workflow.status !== 'active') return;
        if (payloadTenantId && trig.workflow.tenantId !== payloadTenantId) return;

        try {
          await this.workflows.runManually(
            trig.workflowId,
            { event: { name: eventName, payload } },
            { triggerKind: 'event', triggerId: trig.id, triggeredBy: `event:${eventName}` },
          );
          delivered++;
          const now = new Date();
          await this.prisma.workflowTrigger.update({
            where: { id: trig.id },
            data: {
              lastFireAt: now,
              lastFiredAt: now,
              firedCount: { increment: 1 },
            },
          }).catch(() => undefined);
        } catch (e: any) {
          this.logger.warn(`event ${eventName} → trigger ${trig.id} failed: ${e?.message ?? e}`);
        }
      }),
    );

    return { delivered };
  }
}
