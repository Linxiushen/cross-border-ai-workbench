import { Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';
import type { Request } from 'express';
import { PaymentService } from './payment.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';

class CheckoutDto {
  @IsString() catalogId!: string;
  @IsIn(['stripe', 'wechat', 'alipay']) provider!: 'stripe' | 'wechat' | 'alipay';
}

@ApiTags('payment')
@Controller('payment')
export class PaymentController {
  constructor(private readonly payment: PaymentService) {}

  @Get('catalog')
  catalog() {
    return { items: this.payment.listCatalog() };
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('checkout')
  @Idempotent({ ttl: '24h', endpoint: 'POST /payment/checkout' })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto) {
    return this.payment.createCheckoutSession({
      tenantId: user.tenantId,
      userId: user.userId,
      catalogId: dto.catalogId,
      provider: dto.provider,
    });
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('orders')
  orders(@CurrentUser() user: AuthUser) {
    return this.payment.listOrders(user.tenantId);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('orders/:id/dev-simulate-paid')
  simulate(@Param('id') id: string) {
    return this.payment.devSimulatePaid(id);
  }

  /** Stripe webhook 端点：注意此路由不走 JWT 校验，签名由 Stripe SDK 验 */
  @Post('webhook/stripe')
  async stripeWebhook(@Req() req: Request, @Headers('stripe-signature') signature: string) {
    return this.payment.handleStripeWebhook((req as any).rawBody, signature);
  }
}
