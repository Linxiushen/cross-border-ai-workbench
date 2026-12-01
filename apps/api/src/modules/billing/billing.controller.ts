import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BillingService } from './billing.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { positiveBigInt } from '../../common/positive-bigint';

@ApiTags('billing')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('balance')
  async balance(@CurrentUser() user: AuthUser) {
    const credits = await this.billing.getBalance(user.tenantId);
    return { credits };
  }

  @Get('ledger')
  async ledger(@CurrentUser() user: AuthUser, @Query('cursor') cursor?: string) {
    const items = await this.billing.listLedger(user.tenantId, 50, cursor === undefined ? undefined : positiveBigInt(cursor, 'cursor'));
    return {
      items: items.map((e) => ({ ...e, id: e.id.toString() })),
      nextCursor: items.length === 50 ? items[items.length - 1].id.toString() : null,
    };
  }

  @Get('quota')
  quota(@CurrentUser() user: AuthUser) {
    return this.billing.getQuotaStatus(user.tenantId);
  }
}
