import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { PrismaService } from '../../common/prisma.service';
import { AmazonOrdersSyncService } from './orders-sync.service';
import { AmazonInventorySyncService } from './inventory-sync.service';
import { AmazonAdsSyncService } from './ads-sync.service';
import { AmazonReportsService } from './reports.service';

@ApiTags('amazon-sp-api')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('amazon-sp')
export class AmazonSpApiController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: AmazonOrdersSyncService,
    private readonly inventory: AmazonInventorySyncService,
    private readonly ads: AmazonAdsSyncService,
    private readonly reports: AmazonReportsService,
  ) {}

  // ─── Account management ───

  @Get('accounts')
  list(@CurrentUser() user: AuthUser) {
    return this.prisma.amazonAccount.findMany({
      where: { tenantId: user.tenantId },
      select: {
        id: true, sellerId: true, marketplaceId: true, accountName: true,
        region: true, syncStatus: true, lastSyncAt: true, syncError: true, createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Post('accounts')
  create(
    @CurrentUser() user: AuthUser,
    @Body() body: { sellerId: string; marketplaceId: string; refreshToken: string; accountName?: string; region?: 'NA' | 'EU' | 'FE'; lwaClientId?: string },
  ) {
    return this.prisma.amazonAccount.create({
      data: {
        tenantId: user.tenantId,
        sellerId: body.sellerId,
        marketplaceId: body.marketplaceId,
        accountName: body.accountName,
        refreshToken: body.refreshToken,
        region: body.region ?? 'NA',
        lwaClientId: body.lwaClientId,
      },
    });
  }

  @Delete('accounts/:id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.prisma.amazonAccount.deleteMany({ where: { id, tenantId: user.tenantId } });
    return { deleted: true };
  }

  // ─── Orders ───

  @Post('accounts/:id/sync-orders')
  syncOrders(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('sinceDays') sinceDays?: string) {
    const since = sinceDays ? new Date(Date.now() - parseInt(sinceDays, 10) * 86400_000) : undefined;
    return this.orders.syncOrdersForAccount(user.tenantId, id, since);
  }

  @Get('accounts/:id/orders')
  async listOrders(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('limit') limit?: string, @Query('status') status?: string) {
    return this.prisma.amazonOrder.findMany({
      where: { accountId: id, ...(status ? { orderStatus: status } : {}) },
      orderBy: { purchaseDate: 'desc' },
      take: Math.min(parseInt(limit ?? '50', 10), 500),
    });
  }

  @Get('accounts/:id/orders/summary')
  ordersSummary(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('days') days?: string) {
    return this.orders.salesSummary(id, days ? parseInt(days, 10) : 30);
  }

  // ─── Inventory ───

  @Post('accounts/:id/sync-inventory')
  syncInventory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.inventory.syncInventoryForAccount(user.tenantId, id);
  }

  @Get('accounts/:id/inventory')
  async listInventory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.prisma.amazonInventoryItem.findMany({
      where: { accountId: id },
      orderBy: { fulfillableQuantity: 'desc' },
      take: 500,
    });
  }

  @Get('accounts/:id/inventory/stock-risk')
  stockRisk(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.inventory.stockRiskReport(id);
  }

  // ─── Ads ───

  @Post('accounts/:id/sync-ads')
  syncAds(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ads.syncCampaignsForAccount(user.tenantId, id);
  }

  @Get('accounts/:id/ads/campaigns')
  listCampaigns(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.prisma.amazonAdCampaign.findMany({
      where: { accountId: id },
      orderBy: { spendCents7d: 'desc' },
    });
  }

  @Get('accounts/:id/ads/summary')
  adsSummary(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.ads.campaignSummary(id);
  }

  @Post('accounts/:id/ads/campaigns/:campaignId/pause')
  pauseCampaign(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('campaignId') campaignId: string) {
    return this.ads.pauseCampaign(id, campaignId);
  }

  // ─── Reports ───

  @Post('accounts/:id/reports')
  requestReport(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { reportType: string; startDate?: string; endDate?: string },
  ) {
    return this.reports.requestReport({
      accountId: id,
      reportType: body.reportType,
      startDate: body.startDate ? new Date(body.startDate) : undefined,
      endDate: body.endDate ? new Date(body.endDate) : undefined,
    });
  }

  @Get('accounts/:id/reports')
  listReports(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reports.list(id);
  }

  @Post('reports/:reportRowId/poll')
  pollReport(@CurrentUser() user: AuthUser, @Param('reportRowId') reportRowId: string) {
    return this.reports.pollStatus(reportRowId);
  }
}
