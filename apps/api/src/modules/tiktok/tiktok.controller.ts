import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { TikTokService } from './tiktok.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { TikTokRegion, TIKTOK_REGIONS } from './tiktok.types';

@ApiTags('tiktok')
@Controller('tiktok')
export class TikTokController {
  constructor(private readonly tiktok: TikTokService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('authorize')
  authorize(
    @CurrentUser() user: AuthUser,
    @Query('region') region: TikTokRegion = 'US',
    @Res() res: Response,
  ) {
    res.redirect(this.tiktok.getAuthorizeUrl(user.tenantId, region));
  }

  @Get('callback')
  async callback(@Query('state') state: string, @Query('code') code: string, @Res() res: Response) {
    await this.tiktok.handleOAuthCallback({ state, code });
    const webBase = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
    res.redirect(`${webBase}/settings/integrations?status=connected&platform=tiktok`);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('products')
  products(@CurrentUser() user: AuthUser, @Query('region') region: TikTokRegion = 'US') {
    return this.tiktok.listProducts(user.tenantId, region);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('orders')
  orders(
    @CurrentUser() user: AuthUser,
    @Query('region') region: TikTokRegion = 'US',
    @Query('since') since?: string,
  ) {
    const sinceDate = since ? new Date(since) : new Date(Date.now() - 7 * 86400_000);
    return this.tiktok.listOrders(user.tenantId, sinceDate, region);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Get('shops')
  shops(@CurrentUser() user: AuthUser, @Query('region') region: TikTokRegion = 'US') {
    return this.tiktok.listAuthorizedShops(user.tenantId, region);
  }

  @Get('regions')
  regions() {
    return Object.keys(TIKTOK_REGIONS);
  }
}
