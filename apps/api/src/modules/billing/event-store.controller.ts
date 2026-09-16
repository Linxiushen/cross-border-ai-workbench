import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BillingEventStore } from './event-store.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('billing-events')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('billing/events')
export class BillingEventController {
  constructor(private readonly store: BillingEventStore) {}

  // 用户读自己的 — 最近事件 + projection 余额
  @Get('tail')
  async tail(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    const events = await this.store.tail(user.tenantId, limit ? parseInt(limit, 10) : 50);
    const balance = await this.store.getBalance(user.tenantId);
    return {
      balance: { ...balance, lastSeq: balance.lastSeq.toString() },
      events,
    };
  }

  @Get('aggregate')
  aggregate(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.store.aggregate(user.tenantId, days ? parseInt(days, 10) : 30);
  }
}

// Admin: 强制 replay 某 tenant 的 projection（出现漂移时用）
@ApiTags('billing-events-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/billing/events')
export class BillingEventAdminController {
  constructor(private readonly store: BillingEventStore) {}

  @Post('replay/:tenantId')
  replay(@Param('tenantId') tenantId: string) {
    return this.store.replay(tenantId);
  }

  // 写入手工 adjustment（如客服补偿）
  @Post('adjust')
  adjust(
    @CurrentUser() user: AuthUser,
    @Body() body: { tenantId: string; creditsDelta?: number; amountCents?: number; reason: string; idempotencyKey?: string },
  ) {
    return this.store.append({
      tenantId: body.tenantId,
      type: 'adjustment',
      creditsDelta: body.creditsDelta,
      amountCents: body.amountCents,
      payload: { reason: body.reason },
      idempotencyKey: body.idempotencyKey,
      actorUserId: user.userId,
      source: 'admin_manual',
    });
  }
}
