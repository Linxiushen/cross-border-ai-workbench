import { Body, Controller, Get, Headers, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { StripeBillingService } from './stripe-billing.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { StripeClient } from './stripe-client.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('stripe-billing')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('stripe')
export class StripeBillingController {
  constructor(private readonly billing: StripeBillingService) {}

  @Get('plans')
  plans() {
    return this.billing.listPlans();
  }

  @Get('subscription')
  subscription(@CurrentUser() user: AuthUser) {
    return this.billing.getActiveSubscription(user.tenantId);
  }

  @Post('checkout')
  checkout(
    @CurrentUser() user: AuthUser,
    @Body() body: { planCode: string; interval?: 'monthly' | 'yearly'; successUrl: string; cancelUrl: string; trialDays?: number },
  ) {
    return this.billing.startCheckout({
      tenantId: user.tenantId,
      planCode: body.planCode,
      interval: body.interval,
      email: user.email,
      successUrl: body.successUrl,
      cancelUrl: body.cancelUrl,
      trialDays: body.trialDays,
    });
  }

  @Post('portal')
  portal(@CurrentUser() user: AuthUser, @Body() body: { returnUrl: string }) {
    return this.billing.billingPortal(user.tenantId, body.returnUrl);
  }

  @Post('change-plan')
  changePlan(@CurrentUser() user: AuthUser, @Body() body: { planCode: string }) {
    return this.billing.changePlan(user.tenantId, body.planCode);
  }

  @Post('cancel')
  cancel(@CurrentUser() user: AuthUser, @Body() body: { atPeriodEnd?: boolean } = {}) {
    return this.billing.cancel(user.tenantId, body.atPeriodEnd ?? true);
  }

  @Get('invoices')
  invoices(@CurrentUser() user: AuthUser) {
    return this.billing.listInvoices(user.tenantId);
  }
}

/** Admin: 管理 plan catalog */
@ApiTags('stripe-billing-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/stripe')
export class StripeBillingAdminController {
  constructor(private readonly billing: StripeBillingService) {}

  @Post('plans')
  upsertPlan(@Body() body: any) {
    return this.billing.upsertPlan(body);
  }
}

/**
 * Webhook 入口 —— 公开（无 JwtAuthGuard），靠 Stripe 签名验证.
 * 注意: 需要 raw body 来验签 —— main.ts 里给 /api/v1/stripe/webhook 配 rawBody。
 */
@ApiTags('stripe-webhook')
@Controller('stripe/webhook')
export class StripeWebhookController {
  constructor(
    private readonly stripe: StripeClient,
    private readonly webhook: StripeWebhookService,
  ) {}

  @Post()
  async handle(@Req() req: Request, @Headers('stripe-signature') sig: string) {
    // rawBody 由 main.ts 的 bodyParser raw 配置注入到 req.rawBody
    const raw = (req as any).rawBody?.toString('utf8') ?? JSON.stringify(req.body);
    if (!this.stripe.verifyWebhook(raw, sig ?? '')) {
      return { received: false, error: 'invalid signature' };
    }
    const event = typeof req.body === 'object' ? req.body : JSON.parse(raw);
    const r = await this.webhook.handle(event);
    return { received: true, ...r };
  }
}
