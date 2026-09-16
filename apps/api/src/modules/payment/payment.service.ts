import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import Stripe from 'stripe';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import { CATALOG, findItem } from './plan-catalog';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);
  private readonly stripe: InstanceType<typeof Stripe> | null;
  private readonly webhookSecret: string | null;
  private readonly successUrl: string;
  private readonly cancelUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {
    const key = process.env.STRIPE_SECRET_KEY;
    this.stripe = key ? new Stripe(key, { apiVersion: '2026-04-22.dahlia' as any }) : null;
    this.webhookSecret = process.env.STRIPE_WEBHOOK_SECRET ?? null;
    const baseUrl = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
    this.successUrl = `${baseUrl}/settings/billing?status=success&order={CHECKOUT_SESSION_ID}`;
    this.cancelUrl = `${baseUrl}/settings/billing?status=cancel`;
  }

  listCatalog() {
    return CATALOG;
  }

  /** 创建 Stripe Checkout session 或返回二维码占位（其他 provider） */
  async createCheckoutSession(opts: {
    tenantId: string;
    userId: string;
    catalogId: string;
    provider: 'stripe' | 'wechat' | 'alipay';
  }) {
    const item = findItem(opts.catalogId);
    if (!item) throw new NotFoundException('catalog item not found');

    // 入库 pending order
    const order = await this.prisma.paymentOrder.create({
      data: {
        tenantId: opts.tenantId,
        userId: opts.userId,
        provider: opts.provider as any,
        kind: item.kind,
        amountCents: opts.provider === 'stripe' ? item.amountUsdCents : item.amountCnyFen,
        currency: opts.provider === 'stripe' ? 'USD' : 'CNY',
        creditsAdded: item.credits,
        status: 'pending',
        metadata: { catalogId: item.id, label: item.label } as any,
      },
    });

    if (opts.provider === 'stripe') {
      if (!this.stripe) {
        throw new BadRequestException('Stripe not configured. Set STRIPE_SECRET_KEY in .env');
      }
      const session = await this.stripe.checkout.sessions.create({
        mode: item.kind === 'subscription' ? 'subscription' : 'payment',
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: { name: item.label, description: item.description },
              unit_amount: item.amountUsdCents,
              ...(item.kind === 'subscription' ? { recurring: { interval: 'month' } } : {}),
            },
            quantity: 1,
          },
        ],
        success_url: this.successUrl,
        cancel_url: this.cancelUrl,
        client_reference_id: order.id,
        metadata: { order_id: order.id, tenant_id: opts.tenantId },
      });
      await this.prisma.paymentOrder.update({
        where: { id: order.id },
        data: { providerSessionId: session.id },
      });
      return { orderId: order.id, checkoutUrl: session.url, provider: 'stripe' };
    }

    // 微信/支付宝：返回二维码 URL 占位（实际接入需补 SDK）
    return {
      orderId: order.id,
      qrCodeUrl: `https://example.com/qr/${order.id}`,
      provider: opts.provider,
      note: 'Wechat/Alipay SDK not wired in this build — provider response stub',
    };
  }

  async handleStripeWebhook(rawBody: Buffer, signature: string) {
    if (!this.stripe || !this.webhookSecret) {
      this.logger.warn('Stripe webhook hit but not configured');
      return { received: false };
    }
    let event: any;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch (err: any) {
      this.logger.error(`Webhook signature verification failed: ${err.message}`);
      throw new BadRequestException('Invalid webhook signature');
    }

    await this.prisma.paymentEvent.create({
      data: {
        provider: 'stripe',
        eventType: event.type,
        payload: event as any,
        signature,
      },
    });

    if (event.type === 'checkout.session.completed') {
      const session: any = event.data.object;
      const orderId = session.client_reference_id ?? (session.metadata?.order_id as string);
      if (orderId) await this.markPaid(orderId, session.id);
    }
    return { received: true, type: event.type };
  }

  private async markPaid(orderId: string, sessionId: string) {
    const order = await this.prisma.paymentOrder.findUnique({ where: { id: orderId } });
    if (!order || order.status === 'paid') return;

    await this.prisma.$transaction(async (tx) => {
      await tx.paymentOrder.update({
        where: { id: orderId },
        data: { status: 'paid', paidAt: new Date(), providerSessionId: sessionId },
      });
      const lastBalance = await tx.creditLedgerEntry.findFirst({
        where: { tenantId: order.tenantId },
        orderBy: { id: 'desc' },
        select: { balanceAfter: true },
      });
      await tx.creditLedgerEntry.create({
        data: {
          tenantId: order.tenantId,
          userId: order.userId,
          delta: order.creditsAdded,
          balanceAfter: (lastBalance?.balanceAfter ?? 0) + order.creditsAdded,
          reason: order.kind === 'subscription' ? 'subscription' : 'purchase',
          refType: 'payment_order',
          refId: order.id,
        },
      });
    });
    this.logger.log(`Order ${orderId} marked paid · +${order.creditsAdded} credits to tenant ${order.tenantId}`);
  }

  /** 开发模式：手动模拟支付成功（无需 Stripe webhook） */
  async devSimulatePaid(orderId: string) {
    if (process.env.NODE_ENV === 'production') throw new BadRequestException('Disabled in production');
    await this.markPaid(orderId, 'dev_simulated');
    return { simulated: true };
  }

  async listOrders(tenantId: string) {
    return this.prisma.paymentOrder.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}
