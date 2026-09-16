import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { FeatureFlagService } from './feature-flag.service';
import { FlagCron } from './flag.cron';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

@ApiTags('flags')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('flags')
export class FeatureFlagController {
  constructor(private readonly flags: FeatureFlagService) {}

  // 自己评估自己的 flag。前端首屏调用一次拿到一组 flag。
  @Post('evaluate')
  async evaluate(@Req() req: Request, @Body() body: { keys: string[]; context?: Record<string, any> }) {
    const user: any = (req as any).user ?? {};
    return this.flags.evaluateMany(body.keys ?? [], {
      tenantId: user.tenantId,
      userId: user.id,
      plan: user.plan,
      context: body.context,
    });
  }
}

@ApiTags('flags-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/flags')
export class FeatureFlagAdminController {
  constructor(
    private readonly flags: FeatureFlagService,
    private readonly cron: FlagCron,
  ) {}

  @Get()
  list(@Query('tenantId') tenantId?: string) {
    return this.flags.list(tenantId);
  }

  @Post()
  upsert(
    @Req() req: Request,
    @Body()
    body: {
      key: string;
      tenantId?: string | null;
      description?: string;
      status?: 'off' | 'rollout' | 'on';
      rolloutPct?: number;
      targeting?: any;
      variants?: string[];
      salt?: string;
    },
  ) {
    const user: any = (req as any).user ?? {};
    return this.flags.upsert({ ...body, updatedBy: user.id });
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.flags.delete(id);
  }

  @Get(':id/stats')
  stats(@Param('id') id: string, @Query('days') days?: string) {
    return this.flags.experimentStats(id, days ? parseInt(days, 10) : 7);
  }

  /**
   * A/B 转化分析。query:
   *   event=first_purchase | first_chat | signup | <任何 attribution event>
   *   days=14
   *   control=control   （可选：指定 baseline variant）
   */
  @Get(':id/conversion')
  conversion(
    @Param('id') id: string,
    @Query('event') event: string,
    @Query('days') days?: string,
    @Query('control') control?: string,
  ) {
    return this.flags.experimentConversion({
      flagId: id,
      eventKey: event,
      sinceDays: days ? parseInt(days, 10) : 14,
      controlVariant: control,
    });
  }

  /** 读 cron 预算好的 cache；没有 cache 时回退到实时 */
  @Get(':id/conversion-cached')
  cachedConversion(@Param('id') id: string, @Query('event') event: string) {
    return this.flags.getCachedConversion(id, event);
  }

  /** 历史趋势 series：最近 N 天每日 cached snapshot，前端画折线 */
  @Get(':id/conversion-history')
  conversionHistory(
    @Param('id') id: string,
    @Query('event') event: string,
    @Query('days') days?: string,
  ) {
    return this.flags.getConversionHistory({
      flagId: id,
      eventKey: event,
      days: days ? parseInt(days, 10) : 30,
    });
  }

  /** 手动触发 cron（运维 / 调试） */
  @Post('compute-results')
  computeNow(@Query('days') days?: string) {
    return this.cron.runNow(days ? parseInt(days, 10) : 14);
  }

  // 强制清缓存（改完直接生效不用等 30s）
  @Post('invalidate')
  invalidate(@Body() body: { key?: string }) {
    this.flags.invalidate(body.key);
    return { ok: true };
  }

  /** Exposure buffer 健康指标（积压数 / 丢弃数） */
  @Get('exposure-stats')
  exposureStats() {
    return this.flags.exposureStats();
  }
}
