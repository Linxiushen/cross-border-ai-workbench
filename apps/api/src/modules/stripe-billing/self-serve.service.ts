import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { StripeClient } from './stripe-client.service';
import { StripeBillingService } from './stripe-billing.service';

/**
 * SelfServeBillingService —— /settings/subscription 自助页面专用服务.
 *
 * 设计原则:
 *   - **总是返回结构化数据**: 即使 Stripe 未配置也回退到本地 + mock,
 *     前端可以一直渲染 "Stripe not configured" callout 但功能不阻塞.
 *   - **租户隔离强约束**: 所有读 / 写都 where: { tenantId },
 *     绝不接受 caller 传入的外部 tenantId 字段.
 *   - **PlanCatalogEntry 与 BillingPlan 互补**:
 *       · BillingPlan = Stripe-mapped 实际订阅商品 (有 priceId / 走 Stripe)
 *       · PlanCatalogEntry = 营销侧目录 (展示特性 / 排序 / dark-launch 草稿)
 *     先读 PlanCatalogEntry; 若空则回退 BillingPlan 转换;
 *     再都空则用硬编码 DEFAULT_MOCK_PLANS (便于全新部署起步).
 *   - **取消挽留留痕**: cancel 时落 CancellationReason,
 *     方便产品分析"为什么用户走了".
 */
@Injectable()
export class SelfServeBillingService {
  private readonly logger = new Logger(SelfServeBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeClient,
    private readonly billing: StripeBillingService,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // Stripe-configured 探测 —— 前端用它显示 "Stripe not configured" 横幅
  // ─────────────────────────────────────────────────────────────

  isStripeConfigured(): boolean {
    return this.stripe.enabled;
  }

  // ─────────────────────────────────────────────────────────────
  // GET /billing/subscription/current
  // ─────────────────────────────────────────────────────────────

  /**
   * 当前订阅 + 计算续费日期 (renewalDate).
   *
   * 返回字段:
   *   plan      —— { code, name, priceUsdCents, billingCycle, creditsIncluded, features }
   *   status    —— active / trialing / past_due / canceled / none
   *   renewalAt —— ISO; 已取消则为 null
   *   cancelAt  —— 周期末取消时填,否则 null
   *   trialEnd  —— 试用期结束时间
   *   seats     —— quantity 字段
   *   stripeMode —— 'live' | 'mock' (前端用于角标)
   */
  async getCurrentSubscription(tenantId: string): Promise<CurrentSubscriptionDto> {
    const sub = await this.prisma.stripeSubscription.findFirst({
      where: { tenantId, status: { in: ['active', 'trialing', 'past_due'] } },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });

    if (!sub) {
      return {
        plan: null,
        status: 'none',
        renewalAt: null,
        cancelAt: null,
        trialEnd: null,
        seats: 0,
        cancelAtPeriodEnd: false,
        stripeMode: this.isStripeConfigured() ? 'live' : 'mock',
        message: this.isStripeConfigured()
          ? '当前没有活跃订阅,选择套餐开始'
          : 'Stripe 未配置: 当前展示的是 mock 数据,无法发起真实订阅',
      };
    }

    const plan = sub.plan;
    return {
      plan: plan
        ? {
            code: plan.code,
            name: plan.name,
            priceUsdCents:
              sub.interval === 'yearly' && plan.yearlyCents != null
                ? plan.yearlyCents
                : plan.monthlyCents,
            billingCycle: (sub.interval as 'monthly' | 'yearly') ?? 'monthly',
            creditsIncluded: plan.monthlyCredits,
            features: (plan.limits as Record<string, unknown>) ?? {},
          }
        : null,
      status: sub.status as CurrentSubscriptionDto['status'],
      renewalAt: sub.cancelAtPeriodEnd ? null : sub.currentPeriodEnd.toISOString(),
      cancelAt: sub.cancelAtPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
      trialEnd: sub.trialEnd ? sub.trialEnd.toISOString() : null,
      seats: sub.quantity,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      stripeMode: this.isStripeConfigured() ? 'live' : 'mock',
      message: null,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // GET /billing/subscription/plans —— 营销目录
  // ─────────────────────────────────────────────────────────────

  /**
   * 返回 PlanCatalogEntry,若 catalog 表为空回退 BillingPlan,再为空返 mock.
   * 这种"三层回退"让全新部署也能直接渲染页面。
   */
  async listAvailablePlans(tenantId: string): Promise<PlanCatalogDto[]> {
    const catalog = await this.prisma.planCatalogEntry.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { priceUsdCents: 'asc' }],
    });

    if (catalog.length > 0) {
      return catalog.map((c) => ({
        code: c.code,
        name: c.name,
        priceUsdCents: c.priceUsdCents,
        billingCycle: c.billingCycle as 'monthly' | 'yearly',
        creditsIncluded: c.creditsIncluded,
        features: (c.features as Record<string, unknown>) ?? {},
        recommended: !!(c.features as any)?.recommended,
        source: 'catalog',
      }));
    }

    // fallback 1: BillingPlan
    const plans = await this.prisma.billingPlan.findMany({
      where: { active: true },
      orderBy: { sortOrder: 'asc' },
    });
    if (plans.length > 0) {
      return plans.map((p) => ({
        code: p.code,
        name: p.name,
        priceUsdCents: p.monthlyCents,
        billingCycle: 'monthly' as const,
        creditsIncluded: p.monthlyCredits,
        features: (p.limits as Record<string, unknown>) ?? {},
        recommended: p.code === 'pro',
        source: 'billing-plan',
      }));
    }

    // fallback 2: hardcoded mock
    return DEFAULT_MOCK_PLANS;
  }

  // ─────────────────────────────────────────────────────────────
  // POST /billing/subscription/change
  // ─────────────────────────────────────────────────────────────

  async changePlan(
    tenantId: string,
    targetPlanCode: string,
    billingCycle: 'monthly' | 'yearly' = 'monthly',
  ): Promise<{ ok: boolean; mode: 'live' | 'mock'; previousPlan: string | null; newPlan: string }> {
    if (!targetPlanCode) throw new BadRequestException('planCode required');
    const sub = await this.prisma.stripeSubscription.findFirst({
      where: { tenantId, status: { in: ['active', 'trialing', 'past_due'] } },
      include: { plan: true },
    });
    const previousPlan = sub?.plan?.code ?? null;

    if (this.isStripeConfigured() && sub) {
      // 走真实 Stripe 升降级 (复用 StripeBillingService 的逻辑)
      await this.billing.changePlan(tenantId, targetPlanCode);
      return { ok: true, mode: 'live', previousPlan, newPlan: targetPlanCode };
    }

    // Mock 模式: 直接在本地 BillingPlan + StripeSubscription 上模拟切换
    const targetPlan = await this.prisma.billingPlan.findUnique({ where: { code: targetPlanCode } });
    if (!targetPlan) {
      // 兜底: 当 BillingPlan 不存在时(只有 PlanCatalogEntry), 直接刷一条
      throw new BadRequestException(`plan ${targetPlanCode} 不存在; 请管理员先发布`);
    }

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 3600_000);
    if (sub) {
      await this.prisma.stripeSubscription.update({
        where: { id: sub.id },
        data: { planId: targetPlan.id, interval: billingCycle, currentPeriodEnd: periodEnd },
      });
    } else {
      // 创建一个 mock customer + mock subscription, 让用户在 UI 上看到"已订阅"
      const customer = await this.prisma.stripeCustomer.upsert({
        where: { tenantId },
        update: {},
        create: {
          tenantId,
          stripeCustomerId: `mock_cus_${tenantId.slice(0, 8)}`,
          email: null,
        },
      });
      await this.prisma.stripeSubscription.create({
        data: {
          tenantId,
          customerId: customer.id,
          planId: targetPlan.id,
          stripeSubscriptionId: `mock_sub_${Date.now()}`,
          status: 'active' as any,
          interval: billingCycle,
          quantity: 1,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
        },
      });
    }
    return { ok: true, mode: 'mock', previousPlan, newPlan: targetPlanCode };
  }

  // ─────────────────────────────────────────────────────────────
  // GET /billing/subscription/invoices
  // ─────────────────────────────────────────────────────────────

  /**
   * 列出 invoice; 若本地表为空,生成 4 条 mock invoice 让用户能看到表格样式。
   */
  async listInvoices(tenantId: string, limit = 50): Promise<InvoiceDto[]> {
    const real = await this.prisma.stripeInvoice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    if (real.length > 0) {
      return real.map((inv) => ({
        id: inv.id,
        number: inv.number ?? inv.stripeInvoiceId.slice(-8).toUpperCase(),
        amountCents: inv.amountPaidCents || inv.amountDueCents,
        currency: inv.currency,
        status: inv.status as InvoiceDto['status'],
        hostedUrl: inv.hostedInvoiceUrl ?? null,
        pdfUrl: inv.invoicePdf ?? null,
        periodStart: inv.periodStart ? inv.periodStart.toISOString() : null,
        periodEnd: inv.periodEnd ? inv.periodEnd.toISOString() : null,
        createdAt: inv.createdAt.toISOString(),
        paidAt: inv.paidAt ? inv.paidAt.toISOString() : null,
        mock: false,
      }));
    }

    // fallback mock
    if (!this.isStripeConfigured()) {
      return buildMockInvoices();
    }
    return [];
  }

  // ─────────────────────────────────────────────────────────────
  // GET /billing/subscription/payment-methods
  // ─────────────────────────────────────────────────────────────

  /**
   * 列支付方式 —— 真实模式直接拉 Stripe API; mock 模式返回一张"示意卡片"。
   * 返回字段刻意只暴露 last4 / brand / exp,不含 PAN/CVV。
   */
  async listPaymentMethods(tenantId: string): Promise<PaymentMethodDto[]> {
    const customer = await this.prisma.stripeCustomer.findUnique({ where: { tenantId } });
    if (!customer || !this.isStripeConfigured()) {
      return buildMockPaymentMethods(customer?.defaultPaymentMethod);
    }
    try {
      const res: any = await this.stripe.call('GET', 'payment_methods', {
        customer: customer.stripeCustomerId,
        type: 'card',
        limit: 10,
      });
      const items: any[] = res?.data ?? [];
      return items.map((pm) => ({
        id: pm.id,
        brand: pm.card?.brand ?? 'unknown',
        last4: pm.card?.last4 ?? '••••',
        expMonth: pm.card?.exp_month ?? 0,
        expYear: pm.card?.exp_year ?? 0,
        isDefault: pm.id === customer.defaultPaymentMethod,
        mock: false,
      }));
    } catch (err) {
      this.logger.warn(`listPaymentMethods failed for ${tenantId}: ${(err as Error).message}`);
      return buildMockPaymentMethods(customer.defaultPaymentMethod);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // POST /billing/subscription/cancel
  // ─────────────────────────────────────────────────────────────

  /**
   * 取消订阅 + 写挽留分析数据.
   * reason 必填(下拉枚举),feedback 可选(自由文本)。
   * Stripe 真实模式触发 cancel_at_period_end;mock 模式只更新本地。
   */
  async cancelSubscription(input: {
    tenantId: string;
    userId: string;
    reason: string;
    feedback?: string;
    immediate?: boolean;
  }): Promise<{ ok: boolean; effectiveAt: string; mode: 'live' | 'mock' }> {
    if (!input.reason || input.reason.trim().length === 0) {
      throw new BadRequestException('reason required');
    }
    const allowed: string[] = ALLOWED_CANCEL_REASONS.map((r) => r.value);
    if (!allowed.includes(input.reason)) {
      throw new BadRequestException(`reason must be one of: ${allowed.join(', ')}`);
    }

    const sub = await this.prisma.stripeSubscription.findFirst({
      where: { tenantId: input.tenantId, status: { in: ['active', 'trialing', 'past_due'] } },
    });
    if (!sub) throw new NotFoundException('no active subscription to cancel');

    // 写挽留记录(即便 Stripe 调用失败也保留)
    await this.prisma.cancellationReason.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        reason: input.reason,
        feedback: input.feedback?.slice(0, 2000) ?? null,
      },
    });

    let effectiveAt: Date;
    let mode: 'live' | 'mock';
    if (this.isStripeConfigured()) {
      await this.billing.cancel(input.tenantId, !input.immediate);
      effectiveAt = input.immediate ? new Date() : sub.currentPeriodEnd;
      mode = 'live';
    } else {
      // mock: 直接改本地表状态
      const data = input.immediate
        ? { status: 'canceled' as any, canceledAt: new Date(), cancelAtPeriodEnd: false }
        : { cancelAtPeriodEnd: true };
      await this.prisma.stripeSubscription.update({ where: { id: sub.id }, data });
      effectiveAt = input.immediate ? new Date() : sub.currentPeriodEnd;
      mode = 'mock';
    }

    return { ok: true, effectiveAt: effectiveAt.toISOString(), mode };
  }

  // ─────────────────────────────────────────────────────────────
  // 辅助: 取消下拉枚举
  // ─────────────────────────────────────────────────────────────

  listCancelReasons() {
    return ALLOWED_CANCEL_REASONS;
  }

  // ─────────────────────────────────────────────────────────────
  // 辅助: 列出当前 tenant 的取消历史 (admin 调试 / 用户复盘)
  // ─────────────────────────────────────────────────────────────

  async listCancellationHistory(tenantId: string, limit = 20) {
    return this.prisma.cancellationReason.findMany({
      where: { tenantId },
      orderBy: { canceledAt: 'desc' },
      take: limit,
    });
  }
}

// ─────────────────────────────────────────────────────────────
// DTOs (避免泄漏 Prisma model 内部字段)
// ─────────────────────────────────────────────────────────────

export interface CurrentSubscriptionDto {
  plan: {
    code: string;
    name: string;
    priceUsdCents: number;
    billingCycle: 'monthly' | 'yearly';
    creditsIncluded: number;
    features: Record<string, unknown>;
  } | null;
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none';
  renewalAt: string | null;
  cancelAt: string | null;
  trialEnd: string | null;
  seats: number;
  cancelAtPeriodEnd: boolean;
  stripeMode: 'live' | 'mock';
  message: string | null;
}

export interface PlanCatalogDto {
  code: string;
  name: string;
  priceUsdCents: number;
  billingCycle: 'monthly' | 'yearly';
  creditsIncluded: number;
  features: Record<string, unknown>;
  recommended: boolean;
  source: 'catalog' | 'billing-plan' | 'mock';
}

export interface InvoiceDto {
  id: string;
  number: string;
  amountCents: number;
  currency: string;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  hostedUrl: string | null;
  pdfUrl: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
  paidAt: string | null;
  mock: boolean;
}

export interface PaymentMethodDto {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  isDefault: boolean;
  mock: boolean;
}

// ─────────────────────────────────────────────────────────────
// Mock 数据 + 常量
// ─────────────────────────────────────────────────────────────

const ALLOWED_CANCEL_REASONS = [
  { value: 'too_expensive', label: '价格太贵', followup: '希望多少价位可以接受?' },
  { value: 'missing_features', label: '缺少需要的功能', followup: '哪些功能?' },
  { value: 'switched_competitor', label: '换到了竞品', followup: '能告诉我们是哪一家吗?' },
  { value: 'temporary_pause', label: '只是临时不用了', followup: '预计什么时候回来?' },
  { value: 'bugs_or_issues', label: '遇到 Bug / 体验差', followup: '能描述具体问题吗?' },
  { value: 'other', label: '其他原因', followup: '欢迎告诉我们更多' },
] as const;

const DEFAULT_MOCK_PLANS: PlanCatalogDto[] = [
  {
    code: 'free',
    name: 'Free',
    priceUsdCents: 0,
    billingCycle: 'monthly',
    creditsIncluded: 1_000,
    features: { seats: 1, dailyImageGen: 5, monthlyAgentRuns: 50, support: 'community' },
    recommended: false,
    source: 'mock',
  },
  {
    code: 'pro',
    name: 'Pro',
    priceUsdCents: 4900,
    billingCycle: 'monthly',
    creditsIncluded: 50_000,
    features: { seats: 3, dailyImageGen: 100, monthlyAgentRuns: 2_000, support: 'priority' },
    recommended: true,
    source: 'mock',
  },
  {
    code: 'team',
    name: 'Team',
    priceUsdCents: 19900,
    billingCycle: 'monthly',
    creditsIncluded: 250_000,
    features: { seats: 10, dailyImageGen: 500, monthlyAgentRuns: 10_000, support: 'dedicated' },
    recommended: false,
    source: 'mock',
  },
];

function buildMockInvoices(): InvoiceDto[] {
  const now = Date.now();
  const month = 30 * 24 * 3600_000;
  return Array.from({ length: 4 }).map((_, i) => {
    const created = new Date(now - i * month);
    const periodStart = new Date(now - (i + 1) * month);
    const periodEnd = new Date(now - i * month);
    return {
      id: `mock-inv-${i}`,
      number: `MOCK-${String(2026 - 0).slice(-2)}${String(12 - i).padStart(2, '0')}-${(1000 + i).toString()}`,
      amountCents: 4900,
      currency: 'usd',
      status: i === 0 ? 'open' : ('paid' as InvoiceDto['status']),
      hostedUrl: null,
      pdfUrl: null,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      createdAt: created.toISOString(),
      paidAt: i === 0 ? null : created.toISOString(),
      mock: true,
    };
  });
}

function buildMockPaymentMethods(defaultId?: string | null): PaymentMethodDto[] {
  return [
    {
      id: defaultId ?? 'mock_pm_visa',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: new Date().getFullYear() + 2,
      isDefault: true,
      mock: true,
    },
  ];
}
