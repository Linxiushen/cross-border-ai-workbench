import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StripeClient } from './stripe-client.service';

/**
 * StripeBillingService —— 业务层封装订阅生命周期.
 *
 * 核心流程:
 *   1. 用户选 plan → ensureCustomer() → createCheckout() → 重定向 Stripe Checkout
 *   2. 用户付款 → Stripe webhook checkout.session.completed → syncSubscriptionFromStripe()
 *   3. 升级/降级 → changePlan() → Stripe proration → webhook customer.subscription.updated
 *   4. 取消 → cancel() → cancel_at_period_end
 *   5. 月度续费 → webhook invoice.paid → 发放 monthlyCredits
 *
 * 所有 Stripe → 本地 状态变更走 webhook（single source of truth），主动调用只负责"发起"。
 */
@Injectable()
export class StripeBillingService {
  private readonly logger = new Logger(StripeBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeClient,
  ) {}

  // ─── Plans ───

  async listPlans() {
    return this.prisma.billingPlan.findMany({
      where: { active: true },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async upsertPlan(input: {
    code: string;
    name: string;
    description?: string;
    stripePriceId?: string;
    stripeProductId?: string;
    monthlyCents: number;
    yearlyCents?: number;
    monthlyCredits?: number;
    limits?: any;
    sortOrder?: number;
  }) {
    return this.prisma.billingPlan.upsert({
      where: { code: input.code },
      create: {
        code: input.code,
        name: input.name,
        description: input.description,
        stripePriceId: input.stripePriceId,
        stripeProductId: input.stripeProductId,
        monthlyCents: input.monthlyCents,
        yearlyCents: input.yearlyCents,
        monthlyCredits: input.monthlyCredits ?? 0,
        limits: input.limits ?? {},
        sortOrder: input.sortOrder ?? 0,
      },
      update: {
        name: input.name,
        description: input.description,
        stripePriceId: input.stripePriceId,
        stripeProductId: input.stripeProductId,
        monthlyCents: input.monthlyCents,
        yearlyCents: input.yearlyCents,
        monthlyCredits: input.monthlyCredits,
        limits: input.limits,
        sortOrder: input.sortOrder,
      },
    });
  }

  // ─── Customer ───

  async ensureCustomer(tenantId: string, email?: string): Promise<{ id: string; stripeCustomerId: string }> {
    const existing = await this.prisma.stripeCustomer.findUnique({ where: { tenantId } });
    if (existing) return { id: existing.id, stripeCustomerId: existing.stripeCustomerId };

    const stripeCustomer: any = await this.stripe.createCustomer(
      { email, metadata: { tenantId } },
      `cust:${tenantId}`,
    );
    const row = await this.prisma.stripeCustomer.create({
      data: { tenantId, stripeCustomerId: stripeCustomer.id, email },
    });
    return { id: row.id, stripeCustomerId: row.stripeCustomerId };
  }

  // ─── Checkout ───

  async startCheckout(input: {
    tenantId: string;
    planCode: string;
    interval?: 'monthly' | 'yearly';
    email?: string;
    successUrl: string;
    cancelUrl: string;
    trialDays?: number;
  }): Promise<{ checkoutUrl: string }> {
    const plan = await this.prisma.billingPlan.findUnique({ where: { code: input.planCode } });
    if (!plan) throw new NotFoundException(`plan ${input.planCode} not found`);
    if (!plan.stripePriceId) throw new BadRequestException('plan has no stripe price configured');

    const customer = await this.ensureCustomer(input.tenantId, input.email);
    const session: any = await this.stripe.createCheckoutSession({
      customerId: customer.stripeCustomerId,
      priceId: plan.stripePriceId,
      mode: 'subscription',
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      trialDays: input.trialDays,
    });
    return { checkoutUrl: session.url };
  }

  async billingPortal(tenantId: string, returnUrl: string): Promise<{ url: string }> {
    const customer = await this.prisma.stripeCustomer.findUnique({ where: { tenantId } });
    if (!customer) throw new NotFoundException('no stripe customer');
    const session: any = await this.stripe.createBillingPortalSession(customer.stripeCustomerId, returnUrl);
    return { url: session.url };
  }

  // ─── Subscription mgmt ───

  async getActiveSubscription(tenantId: string) {
    return this.prisma.stripeSubscription.findFirst({
      where: { tenantId, status: { in: ['active', 'trialing', 'past_due'] } },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async changePlan(tenantId: string, newPlanCode: string): Promise<{ ok: boolean }> {
    const sub = await this.getActiveSubscription(tenantId);
    if (!sub) throw new BadRequestException('no active subscription to change');
    const newPlan = await this.prisma.billingPlan.findUnique({ where: { code: newPlanCode } });
    if (!newPlan?.stripePriceId) throw new BadRequestException('target plan invalid');

    const stripeSub: any = await this.stripe.getSubscription(sub.stripeSubscriptionId);
    const itemId = stripeSub.items?.data?.[0]?.id;
    if (!itemId) throw new BadRequestException('cannot resolve subscription item');

    await this.stripe.updateSubscriptionPrice(sub.stripeSubscriptionId, itemId, newPlan.stripePriceId, sub.quantity);
    // 本地状态由 webhook customer.subscription.updated 同步；这里仅乐观更新 planId
    await this.prisma.stripeSubscription.update({ where: { id: sub.id }, data: { planId: newPlan.id } });
    return { ok: true };
  }

  async cancel(tenantId: string, atPeriodEnd = true): Promise<{ ok: boolean }> {
    const sub = await this.getActiveSubscription(tenantId);
    if (!sub) throw new BadRequestException('no active subscription');
    await this.stripe.cancelSubscription(sub.stripeSubscriptionId, atPeriodEnd);
    await this.prisma.stripeSubscription.update({
      where: { id: sub.id },
      data: { cancelAtPeriodEnd: atPeriodEnd, ...(atPeriodEnd ? {} : { status: 'canceled', canceledAt: new Date() }) },
    });
    return { ok: true };
  }

  async listInvoices(tenantId: string) {
    return this.prisma.stripeInvoice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  // ─── Webhook sync (called by webhook controller) ───

  /** 把 Stripe subscription object 同步到本地表 */
  async syncSubscriptionFromStripe(stripeSub: any): Promise<void> {
    const customerStripeId = typeof stripeSub.customer === 'string' ? stripeSub.customer : stripeSub.customer?.id;
    const customer = await this.prisma.stripeCustomer.findUnique({ where: { stripeCustomerId: customerStripeId } });
    if (!customer) {
      this.logger.warn(`webhook sub for unknown customer ${customerStripeId}`);
      return;
    }
    const priceId = stripeSub.items?.data?.[0]?.price?.id;
    const plan = priceId
      ? await this.prisma.billingPlan.findFirst({ where: { stripePriceId: priceId } })
      : null;

    const data = {
      tenantId: customer.tenantId,
      customerId: customer.id,
      planId: plan?.id ?? (await this.fallbackPlanId()),
      status: mapStatus(stripeSub.status),
      interval: stripeSub.items?.data?.[0]?.price?.recurring?.interval === 'year' ? 'yearly' : 'monthly',
      quantity: stripeSub.items?.data?.[0]?.quantity ?? 1,
      currentPeriodStart: new Date(stripeSub.current_period_start * 1000),
      currentPeriodEnd: new Date(stripeSub.current_period_end * 1000),
      cancelAtPeriodEnd: !!stripeSub.cancel_at_period_end,
      canceledAt: stripeSub.canceled_at ? new Date(stripeSub.canceled_at * 1000) : null,
      trialEnd: stripeSub.trial_end ? new Date(stripeSub.trial_end * 1000) : null,
    };

    await this.prisma.stripeSubscription.upsert({
      where: { stripeSubscriptionId: stripeSub.id },
      create: { stripeSubscriptionId: stripeSub.id, ...data },
      update: data,
    });
  }

  /** invoice.paid → 同步 invoice + 发放 monthlyCredits */
  async syncInvoiceFromStripe(inv: any, grantCredits: (tenantId: string, amount: number, ref: string) => Promise<void>): Promise<void> {
    const customerStripeId = typeof inv.customer === 'string' ? inv.customer : inv.customer?.id;
    const customer = await this.prisma.stripeCustomer.findUnique({ where: { stripeCustomerId: customerStripeId } });
    if (!customer) return;

    const data = {
      tenantId: customer.tenantId,
      customerId: customer.id,
      number: inv.number ?? null,
      status: mapInvoiceStatus(inv.status),
      amountDueCents: inv.amount_due ?? 0,
      amountPaidCents: inv.amount_paid ?? 0,
      currency: inv.currency ?? 'usd',
      hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
      invoicePdf: inv.invoice_pdf ?? null,
      periodStart: inv.period_start ? new Date(inv.period_start * 1000) : null,
      periodEnd: inv.period_end ? new Date(inv.period_end * 1000) : null,
      paidAt: inv.status === 'paid' ? new Date() : null,
    };

    await this.prisma.stripeInvoice.upsert({
      where: { stripeInvoiceId: inv.id },
      create: { stripeInvoiceId: inv.id, ...data },
      update: data,
    });

    // 发 credits（仅 paid 且非首次重复发）
    if (inv.status === 'paid' && inv.billing_reason === 'subscription_cycle') {
      const sub = await this.prisma.stripeSubscription.findFirst({
        where: { tenantId: customer.tenantId },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
      });
      if (sub?.plan && sub.plan.monthlyCredits > 0) {
        await grantCredits(customer.tenantId, sub.plan.monthlyCredits, `stripe_invoice:${inv.id}`);
      }
    }
  }

  private async fallbackPlanId(): Promise<string> {
    const free = await this.prisma.billingPlan.findFirst({ where: { code: 'free' } });
    if (free) return free.id;
    // 没有任何 plan 时建一个占位
    const created = await this.prisma.billingPlan.create({
      data: { code: 'unknown', name: 'Unknown', monthlyCents: 0 },
    });
    return created.id;
  }
}

function mapStatus(s: string): any {
  const valid = ['trialing', 'active', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused'];
  return valid.includes(s) ? s : 'incomplete';
}
function mapInvoiceStatus(s: string): any {
  const valid = ['draft', 'open', 'paid', 'void', 'uncollectible'];
  return valid.includes(s) ? s : 'open';
}
