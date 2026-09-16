import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AlertService, AlertSeverity } from './alert.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

@ApiTags('alert-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/alerts')
export class AlertAdminController {
  constructor(private readonly alerts: AlertService) {}

  /** 烟测：触发一条强制告警（不受 24h dedupe 限制），ops 用来验证 Slack/email 配置 */
  @Post('test')
  test(@Body() body: { severity?: AlertSeverity; title?: string; body?: string }) {
    return this.alerts.send({
      dedupeKey: `manual.test:${Date.now()}`,
      severity: body.severity ?? 'info',
      title: body.title ?? 'Neptune alert smoke test',
      body: body.body ?? 'If you see this, the alert pipeline is working.',
      fields: { triggeredBy: 'admin', source: 'manual' },
      force: true,
    });
  }

  /** 历史告警查询 —— 支持按 severity / dedupeKey 过滤，默认拉最近 100 条 */
  @Get('history')
  history(
    @Query('limit') limit?: string,
    @Query('severity') severity?: AlertSeverity,
    @Query('dedupeKey') dedupeKey?: string,
  ) {
    return this.alerts.history({
      limit: limit ? parseInt(limit, 10) : 100,
      severity,
      dedupeKey,
    });
  }

  /** 噪点 top N：最频繁触发的 dedupeKey，看真正堆积在 dedupe 后面的告警 */
  @Get('noisiest')
  noisiest(@Query('days') days?: string, @Query('limit') limit?: string) {
    return this.alerts.noisiest(
      days ? parseInt(days, 10) : 7,
      limit ? parseInt(limit, 10) : 20,
    );
  }

  /** 手动触发清理（默认 30 天） */
  @Post('purge')
  purge(@Query('days') days?: string) {
    return this.alerts.purgeOld(days ? parseInt(days, 10) : 30);
  }

  /** 重发某条历史告警（force=true 绕过 dedupe，会写一条新的 log 行） */
  @Post(':id/redeliver')
  redeliver(@Param('id') id: string) {
    return this.alerts.redeliver(id);
  }

  // ─── Manual silence ───

  @Get('silences')
  silences() {
    return this.alerts.listSilences();
  }

  @Post('silence')
  silence(
    @Req() req: Request,
    @Body() body: { dedupeKey: string; durationMinutes?: number; reason?: string },
  ) {
    const user: any = (req as any).user ?? {};
    return this.alerts.silence({
      dedupeKey: body.dedupeKey,
      durationMinutes: body.durationMinutes ?? 1440,
      reason: body.reason,
      silencedBy: user.userId,
    });
  }

  @Delete('silence/:dedupeKey')
  unsilence(@Param('dedupeKey') dedupeKey: string) {
    return this.alerts.unsilence(decodeURIComponent(dedupeKey));
  }
}
