import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AnalyticsService } from './analytics.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

@ApiTags('analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('summary')
  summary(@CurrentUser() user: AuthUser) {
    return this.analytics.kpiSummary(user.tenantId);
  }

  @Get('agent-trend')
  agentTrend(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.agentCallsTrend(user.tenantId, days ? parseInt(days) : 14);
  }

  @Get('feature-breakdown')
  features(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.featureBreakdown(user.tenantId, days ? parseInt(days) : 30);
  }

  @Get('job-status')
  jobStatus(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.jobStatus(user.tenantId, days ? parseInt(days) : 7);
  }

  @Get('feature-latency')
  latency(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.featureLatency(user.tenantId, days ? parseInt(days) : 14);
  }

  @Get('revenue-trend')
  revenue(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.analytics.revenueTrend(user.tenantId, days ? parseInt(days) : 30);
  }
}
