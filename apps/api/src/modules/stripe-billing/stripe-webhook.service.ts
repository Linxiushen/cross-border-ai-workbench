import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StripeBillingService } from './stripe-billing.service';
import { BillingEventStore } from '../billing/event-store.service';

/**
 * Stripe webhook 处理器 —— 幂等 + 路由到对应 sync 逻辑.
 *
 * 关键: Stripe 会重投事件（at-least-once），所以:
 *   1. 先按 event.id 去重（StripeWebhookEvent 表 PK）
 *   2. 已处理过直接返 200（Stripe 看到 200 停止重投）
 *   3. 处理失败记 error，返 500 让 Stripe 稍后重投
 *
 * 处理的事件:
 *   - checkout.session.completed   → 拉 subscription 同步
 *   - customer.subscription.created/updated/deleted → syncSubscription
 *   - invoice.paid / invoice.payment_failed → syncInvoice + 发 credits / 标 delinquent
 */
@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: StripeBillingService,
    private readonly events: BillingEventStore,
  ) {}

  async handle(event: any): Promise<{ processed: boolean; reason?: string }> {
    const eventId: string = event.id;
    if (!eventId) return { processed: false, reason: 'no event id' };

    // 幂等: 已存在且 processed → skip
    const existing = await this.prisma.stripeWebhookEvent.findUnique({ where: { stripeEventId: eventId } });
    if (existing?.processed) {
      return { processed: true, reason: 'already processed' };
    }
    if (!existing) {
      await this.prisma.stripeWebhookEvent.create({
        data: { stripeEventId: eventId, type: event.type, payload: event as any },
      }).catch(() => {});
    }

    try {
      await this.route(event);
      await this.prisma.stripeWebhookEvent.update({
        where: { stripeEventId: eventId },
        data: { processed: true, processedAt: new Date(), error: null },
      });
      return { processed: true };
    } catch (e: any) {
      this.logger.error(`webhook ${event.type} (${eventId}) failed: ${e.message}`);
      await this.prisma.stripeWebhookEvent.update({
        where: { stripeEventId: eventId },
        data: { error: e.message?.slice(0, 2000) ?? 'unknown' },
      }).catch(() => {});
      throw e; // 让 controller 返 500 触发 Stripe 重投
    }
  }

  private async route(event: any): Promise<void> {
    const obj = event.data?.object ?? {};
    switch (event.type) {
      case 'checkout.session.completed': {
        // session 完成后 subscription 已存在；拉它来同步
        const subId = obj.subscription;
        if (subId) {
          // 这里用 billing service 的 stripe client 拉 subscription（通过 syncSubscriptionFromStripe 接收 obj）
          // 简化：直接传入 session 的 subscription id，下一步靠 customer.subscription.created 补全
          this.logger.log(`checkout completed for subscription ${subId}`);
        }
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        await this.billing.syncSubscriptionFromStripe(obj);
        break;
      }
      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        await this.billing.syncInvoiceFromStripe(obj, async (tenantId, amount, ref) => {
          // 发放订阅 credits → 走 event store 记一笔 credit_grant
          await this.events.append({
            tenantId,
            type: 'credit_grant',
            creditsDelta: amount,
            payload: { reason: 'subscription_credits', ref },
            idempotencyKey: ref,
            source: 'stripe_webhook',
          });
        });
        break;
      }
      case 'invoice.payment_failed': {
        const customerStripeId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
        if (customerStripeId) {
          await this.prisma.stripeCustomer.updateMany({
            where: { stripeCustomerId: customerStripeId },
            data: { delinquent: true },
          });
        }
        break;
      }
      default:
        this.logger.debug(`unhandled stripe event type: ${event.type}`);
    }
  }
}
