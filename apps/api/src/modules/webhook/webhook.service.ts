import { Injectable, Logger, OnModuleInit, BadRequestException, NotFoundException, Optional } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';
import { JobQueueService } from '../queue/job-queue.service';
import { AlertService } from '../alert/alert.service';
import { env } from '../../common/env';
import { assertPublicHttpUrl } from '../../common/ssrf-guard';
import { WebhookHttpService } from './webhook-http.service';

const QUEUE_NAME = 'webhook-delivery';
const TIMEOUT_MS = 5000;
const MAX_ATTEMPTS = 5;

interface DispatchPayload {
  subscriptionId: string;
  eventType: string;
  body: any;
  deliveryId: string;
}

/**
 * Webhook Outgoing System
 *
 * 协议:
 *   POST <subscription.url>
 *   Headers:
 *     X-Neptune-Event: <event_type>
 *     X-Neptune-Delivery: <uuid>
 *     X-Neptune-Signature: t=<ts>,v1=<HMAC_SHA256(ts.body, secret)>   # Stripe-style
 *   Body: { event, ts, data }
 *
 * 重试: 5 次指数退避（5s → 10s → 20s → 40s → 80s）由 JobQueueService 自动管
 * 死信: 第 5 次还失败 → status=dead，需要 admin 介入
 * 自动停用: 连续 50 次失败 → subscription.status = failed
 *
 * 签名验证（用户那侧）:
 *   const sig = req.headers['x-neptune-signature'];
 *   const expected = hmac256(`${ts}.${rawBody}`, secret);
 *   const ok = timingSafeEqual(sig.split('v1=')[1], expected);
 */
@Injectable()
export class WebhookService implements OnModuleInit {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: JobQueueService,
    private readonly http: WebhookHttpService,
    @Optional() private readonly alerts?: AlertService,
  ) {}

  onModuleInit() {
    this.queue.registerWorker(QUEUE_NAME, this.deliverHandler.bind(this), { pollMs: 1000, batchSize: 5 });
  }

  // ───────────── Subscription CRUD ─────────────

  async createSubscription(tenantId: string, url: string, events: string[]) {
    // SSRF guard: webhook delivery POSTs to this URL server-side and stores the
    // response — block internal/loopback/metadata targets (was only a http(s) check).
    assertPublicHttpUrl(url, 'url');
    if (events.length === 0) throw new BadRequestException('events array required');
    const secret = 'whsec_' + randomBytes(24).toString('hex');
    return this.prisma.webhookSubscription.create({
      data: { tenantId, url, events, secret },
    });
  }

  list(tenantId: string) {
    return this.prisma.webhookSubscription.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { deliveries: true } } },
    });
  }

  async listDeliveries(tenantId: string, subId: string) {
    const sub = await this.prisma.webhookSubscription.findUnique({ where: { id: subId } });
    if (!sub || sub.tenantId !== tenantId) throw new NotFoundException();
    return (await this.prisma.webhookDelivery.findMany({
      where: { subscriptionId: subId },
      orderBy: { id: 'desc' },
      take: 50,
    })).map((d) => ({ ...d, id: d.id.toString() }));
  }

  async remove(tenantId: string, id: string) {
    await this.prisma.webhookSubscription.deleteMany({ where: { id, tenantId } });
    return { deleted: true };
  }

  /**
   * 重投: 找到原 delivery，写一条新的 dispatched 记录，入新 job_queue 项。
   * 设计上不更新旧 delivery —— 保留完整历史方便审计/排查（Stripe 也是这么做的）。
   * 同时把 subscription 从 failed 拉回 active 状态（admin 重投显然觉得已经修好了）。
   */
  async redeliver(tenantId: string, deliveryId: string): Promise<{ newDeliveryId: string }> {
    const original = await this.prisma.webhookDelivery.findUnique({
      where: { id: BigInt(deliveryId) },
      include: { subscription: true },
    });
    if (!original || original.subscription.tenantId !== tenantId) {
      throw new NotFoundException('delivery not found');
    }
    const sub = original.subscription;
    const ts = Math.floor(Date.now() / 1000);
    const bodyStr = JSON.stringify(original.payload);
    const signature = `t=${ts},v1=${createHmac('sha256', sub.secret).update(`${ts}.${bodyStr}`).digest('hex')}`;

    const newDelivery = await this.prisma.webhookDelivery.create({
      data: {
        subscriptionId: sub.id,
        eventType: original.eventType,
        payload: original.payload as any,
        signature,
        status: 'dispatched',
      },
    });

    // sub 之前可能因连续失败被设为 failed —— 既然 admin 重投了，恢复 active + 清零失败计数
    if (sub.status === 'failed' || sub.failureCount > 0) {
      await this.prisma.webhookSubscription.update({
        where: { id: sub.id },
        data: { status: 'active', failureCount: 0 },
      });
    }

    await this.queue.enqueue(
      QUEUE_NAME,
      {
        subscriptionId: sub.id,
        eventType: original.eventType,
        body: original.payload,
        deliveryId: newDelivery.id.toString(),
      } satisfies DispatchPayload,
      { maxAttempts: MAX_ATTEMPTS, priority: 70 }, // 手动重投优先级略高
    );

    return { newDeliveryId: newDelivery.id.toString() };
  }

  /** 一次性 redeliver 一个 subscription 下所有 failed / dispatched 但未 succeeded 的 delivery */
  async redeliverAllFailed(tenantId: string, subId: string): Promise<{ count: number }> {
    const sub = await this.prisma.webhookSubscription.findUnique({ where: { id: subId } });
    if (!sub || sub.tenantId !== tenantId) throw new NotFoundException('subscription not found');
    const failed = await this.prisma.webhookDelivery.findMany({
      where: { subscriptionId: subId, status: 'failed' },
      orderBy: { id: 'desc' },
      take: 100,
    });
    let count = 0;
    for (const d of failed) {
      try {
        await this.redeliver(tenantId, d.id.toString());
        count++;
      } catch (e) {
        this.logger.warn(`redeliver failed for delivery ${d.id}: ${(e as Error).message}`);
      }
    }
    return { count };
  }

  // ───────────── Fire-and-forget public API ─────────────

  /** 业务代码调用：触发一个事件 → 所有订阅了该事件的 webhook 都会异步收到 */
  async emit(tenantId: string, eventType: string, data: any) {
    const subs = await this.prisma.webhookSubscription.findMany({
      where: { tenantId, status: 'active', events: { has: eventType } },
    });
    if (subs.length === 0) return { dispatched: 0 };

    let dispatched = 0;
    for (const sub of subs) {
      const ts = Math.floor(Date.now() / 1000);
      const body = { event: eventType, ts, data };
      const bodyStr = JSON.stringify(body);
      const signature = `t=${ts},v1=${createHmac('sha256', sub.secret).update(`${ts}.${bodyStr}`).digest('hex')}`;

      const delivery = await this.prisma.webhookDelivery.create({
        data: {
          subscriptionId: sub.id,
          eventType,
          payload: body as any,
          signature,
          status: 'dispatched',
        },
      });

      await this.queue.enqueue(
        QUEUE_NAME,
        { subscriptionId: sub.id, eventType, body, deliveryId: delivery.id.toString() } satisfies DispatchPayload,
        { maxAttempts: MAX_ATTEMPTS, priority: 60 },
      );
      dispatched++;
    }
    return { dispatched };
  }

  // ───────────── Job handler ─────────────

  private async deliverHandler(payload: DispatchPayload, job: { id: string; attempts: number }) {
    const sub = await this.prisma.webhookSubscription.findUnique({ where: { id: payload.subscriptionId } });
    if (!sub) throw new Error(`subscription ${payload.subscriptionId} no longer exists`);

    const ts = Math.floor(Date.now() / 1000);
    const bodyStr = JSON.stringify(payload.body);
    const signature = `t=${ts},v1=${createHmac('sha256', sub.secret).update(`${ts}.${bodyStr}`).digest('hex')}`;

    let status = 0;
    let responseBody = '';
    try {
      // Re-validate at delivery time too — defends rows created before this guard
      // and defeats edit-after-create; a blocked URL fails delivery, never fetches.
      assertPublicHttpUrl(sub.url, 'subscription url');
      const res = await this.http.post(sub.url, {
          'Content-Type': 'application/json',
          'User-Agent': 'Neptune-Webhook/1.0',
          'X-Neptune-Event': payload.eventType,
          'X-Neptune-Delivery': payload.deliveryId,
          'X-Neptune-Signature': signature,
      }, bodyStr, TIMEOUT_MS);
      status = res.status;
      responseBody = res.body;
    } catch {
      // Persist a failed attempt for network/SSRF failures as well; queued rows
      // must not remain misleadingly "dispatched" until all retries are dead.
      responseBody = 'Webhook request failed';
    }

    const ok = status >= 200 && status < 300;
    await this.prisma.webhookDelivery.update({
      where: { id: BigInt(payload.deliveryId) },
      data: {
        attempt: job.attempts,
        responseStatus: status,
        responseBody,
        status: ok ? 'succeeded' : 'failed',
        succeededAt: ok ? new Date() : null,
      },
    });

    if (ok) {
      await this.prisma.webhookSubscription.update({
        where: { id: sub.id },
        data: { failureCount: 0, lastSuccessAt: new Date() },
      });
    } else {
      const updated = await this.prisma.webhookSubscription.update({
        where: { id: sub.id },
        data: {
          failureCount: { increment: 1 },
          lastFailureAt: new Date(),
        },
      });
      const newFail = updated.failureCount;
      if (newFail >= 50) await this.prisma.webhookSubscription.updateMany({ where: { id: sub.id, status: 'active', failureCount: { gte: 50 } }, data: { status: 'failed' } });

      // 告警: (1) 单条 delivery 达到 max attempts; (2) sub 因为 50 连击被自动 paused
      const reachedMax = job.attempts >= MAX_ATTEMPTS;
      if (reachedMax) {
        this.alerts?.send({
          dedupeKey: `webhook.dead-letter:sub:${sub.id}`,
          severity: 'warning',
          title: 'Webhook delivery dead-lettered',
          body: `Subscription ${sub.id} (${sub.url}) gave up delivering event \`${payload.eventType}\` after ${MAX_ATTEMPTS} attempts.`,
          fields: {
            tenantId: sub.tenantId,
            url: sub.url,
            event: payload.eventType,
            lastResponseStatus: String(status),
            failureCount: String(newFail),
          },
        });
      }
      if (newFail >= 50 && sub.status !== 'failed') {
        this.alerts?.send({
          dedupeKey: `webhook.auto-paused:sub:${sub.id}`,
          severity: 'critical',
          title: 'Webhook subscription auto-paused',
          body: `Subscription ${sub.id} (${sub.url}) failed 50 deliveries in a row and was set to status=failed. Manual intervention required (verify endpoint then redeliver-failed).`,
          fields: {
            tenantId: sub.tenantId,
            url: sub.url,
            failureCount: String(newFail),
          },
        });
      }
      // Throw → job_queue 走指数退避 retry
      throw new Error(`Webhook delivery failed (HTTP ${status})`);
    }
  }

  /**
   * 定时巡检：扫最近 N 分钟内变成 dead 的 webhook job，按 tenant 聚合后告警。
   * 防止 sub 没到 50 阈值但连续多个不同 delivery 都失败（流量大时这很常见）。
   * 由 AlertSweepCron 调用。
   */
  async sweepDeadAlerts(windowMinutes = 10): Promise<{ alerted: number; deadInWindow: number }> {
    const since = new Date(Date.now() - windowMinutes * 60_000);
    const dead = await this.prisma.jobQueueItem.findMany({
      where: { queue: QUEUE_NAME, status: 'dead', finishedAt: { gte: since } },
      select: { payload: true, finishedAt: true },
      take: 500,
    });
    if (!dead.length) return { alerted: 0, deadInWindow: 0 };

    // 按 subscriptionId 聚合
    const bySub = new Map<string, number>();
    for (const d of dead) {
      const p = d.payload as any;
      const sid = p?.subscriptionId;
      if (sid) bySub.set(sid, (bySub.get(sid) ?? 0) + 1);
    }

    const threshold = env().ALERT_DEAD_THRESHOLD;
    let alerted = 0;
    for (const [subId, count] of bySub) {
      if (count < threshold) continue;
      const sub = await this.prisma.webhookSubscription.findUnique({ where: { id: subId } });
      if (!sub) continue;
      const r = await this.alerts?.send({
        dedupeKey: `webhook.dead-cluster:sub:${subId}`,
        severity: 'warning',
        title: 'Webhook subscription accumulating dead-letters',
        body: `${count} dead-letter events for sub ${subId} (${sub.url}) in the last ${windowMinutes}m. Investigate before it auto-pauses at 50.`,
        fields: { tenantId: sub.tenantId, url: sub.url, deadInWindow: String(count) },
      });
      if (r?.sent) alerted++;
    }
    return { alerted, deadInWindow: dead.length };
  }
}
