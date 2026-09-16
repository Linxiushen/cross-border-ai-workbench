import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SelfServeBillingService } from './self-serve.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * SelfServeBillingController —— /settings/subscription 自助页面专用 HTTP 接口.
 *
 * 路由前缀: `billing/subscription`
 *   → 与已有的 `stripe/subscription` (单条 active sub) 路由刻意分开,
 *     避免与 `stripe/:id` 风格的 catch-all 冲突,
 *     也让"前台自助"和"原生 Stripe 集成"在 URL 上一眼区分。
 *
 * 所有路由都通过 JwtAuthGuard, tenantId 一律取 req.user.tenantId,
 * 绝不接受 body / query 里的 tenantId 字段。
 *
 * 路由编排刻意把 **具体路径放前面、参数化路径放后面**:
 *   /current     → 字面量,先声明
 *   /plans       → 字面量
 *   /invoices    → 字面量
 *   /change      → POST 字面量
 *   /cancel      → POST 字面量
 * 没有 :id catch-all,因此自然安全。
 */
@ApiTags('billing-self-serve')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('billing/subscription')
export class SelfServeBillingController {
  constructor(private readonly service: SelfServeBillingService) {}

  // ─── Reads ───────────────────────────────────────────────────

  @Get('current')
  @ApiOperation({ summary: '当前订阅 + 续费日期' })
  current(@CurrentUser() user: AuthUser) {
    return this.service.getCurrentSubscription(user.tenantId);
  }

  @Get('plans')
  @ApiOperation({ summary: '可选套餐目录 (PlanCatalogEntry → BillingPlan → mock 三级回退)' })
  plans(@CurrentUser() user: AuthUser) {
    return this.service.listAvailablePlans(user.tenantId);
  }

  @Get('invoices')
  @ApiOperation({ summary: '账单历史' })
  invoices(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.service.listInvoices(user.tenantId, limit ? Math.min(200, parseInt(limit, 10) || 50) : 50);
  }

  @Get('payment-methods')
  @ApiOperation({ summary: '已绑定支付方式 (只暴露 brand / last4 / exp)' })
  paymentMethods(@CurrentUser() user: AuthUser) {
    return this.service.listPaymentMethods(user.tenantId);
  }

  @Get('cancel-reasons')
  @ApiOperation({ summary: '取消挽留下拉枚举' })
  cancelReasons() {
    return this.service.listCancelReasons();
  }

  @Get('cancellation-history')
  @ApiOperation({ summary: '本租户的取消记录(挽留分析)' })
  cancellationHistory(@CurrentUser() user: AuthUser) {
    return this.service.listCancellationHistory(user.tenantId);
  }

  // ─── Mutations ───────────────────────────────────────────────

  @Post('change')
  @ApiOperation({ summary: '切换套餐 (Stripe 模式按比例 proration; mock 模式直接改本地)' })
  change(
    @CurrentUser() user: AuthUser,
    @Body() body: { planCode: string; billingCycle?: 'monthly' | 'yearly' },
  ) {
    return this.service.changePlan(user.tenantId, body.planCode, body.billingCycle ?? 'monthly');
  }

  @Post('cancel')
  @ApiOperation({ summary: '取消订阅并记录原因(挽留)' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Body() body: { reason: string; feedback?: string; immediate?: boolean },
  ) {
    return this.service.cancelSubscription({
      tenantId: user.tenantId,
      userId: user.userId,
      reason: body.reason,
      feedback: body.feedback,
      immediate: !!body.immediate,
    });
  }
}
