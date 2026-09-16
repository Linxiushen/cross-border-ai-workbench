import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AmazonService } from './amazon.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { MarketplaceCode, MARKETPLACE_IDS } from './spapi.types';

@ApiTags('amazon')
@Controller('amazon')
export class AmazonController {
  constructor(private readonly amazon: AmazonService) {}

  /** 跳转 Amazon OAuth 同意页面 */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('authorize')
  authorize(
    @CurrentUser() user: AuthUser,
    @Query('marketplace') marketplace: MarketplaceCode = 'US',
    @Res() res: Response,
  ) {
    const url = this.amazon.getAuthorizeUrl(user.tenantId, marketplace);
    res.redirect(url);
  }

  /** OAuth 回调：Amazon 重定向回这里附带 spapi_oauth_code */
  @Get('callback')
  async callback(
    @Query('state') state: string,
    @Query('spapi_oauth_code') code: string,
    @Query('selling_partner_id') sellingPartnerId: string,
    @Res() res: Response,
  ) {
    await this.amazon.handleOAuthCallback({ state, spapi_oauth_code: code, selling_partner_id: sellingPartnerId });
    const webBase = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
    res.redirect(`${webBase}/settings/integrations?status=connected`);
  }

  /** 读取 ASIN（绑了账号走真 SP-API，否则 mock） */
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('catalog/:asin')
  catalog(
    @CurrentUser() user: AuthUser,
    @Param('asin') asin: string,
    @Query('marketplace') marketplace: MarketplaceCode = 'US',
  ) {
    return this.amazon.getCatalogItem(user.tenantId, asin, marketplace);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('inventory')
  inventory(@CurrentUser() user: AuthUser, @Query('marketplace') marketplace: MarketplaceCode = 'US') {
    return this.amazon.getInventory(user.tenantId, marketplace);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('orders')
  orders(@CurrentUser() user: AuthUser, @Query('marketplace') marketplace: MarketplaceCode = 'US', @Query('since') since?: string) {
    const sinceDate = since ? new Date(since) : new Date(Date.now() - 30 * 86400_000);
    return this.amazon.listOrders(user.tenantId, sinceDate, marketplace);
  }

  /** 列出所有支持的 marketplace */
  @Get('marketplaces')
  marketplaces() {
    return Object.entries(MARKETPLACE_IDS).map(([code, id]) => ({ code, id }));
  }
}
