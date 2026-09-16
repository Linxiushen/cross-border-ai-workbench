import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';
import { WorkflowAnalyticsService } from './analytics.service';

/**
 * Per-workflow analytics endpoints powering the dashboard.
 *
 * Route layout
 *   GET /workflow-engine/:id/analytics/overview      composite KPI strip + series + top
 *   GET /workflow-engine/:id/analytics/success-rate  bucketed series
 *   GET /workflow-engine/:id/analytics/latency       bucketed p50/p95/p99
 *   GET /workflow-engine/:id/analytics/top-nodes     top failing nodes
 *   GET /workflow-engine/:id/analytics/failure-heatmap node × bucket grid
 *   GET /workflow-engine/:id/analytics/retry-heatmap retry attempts heatmap
 *   GET /workflow-engine/:id/analytics/cost-trend    daily cost series
 *   GET /workflow-engine/analytics/tenant-overview   tenant-wide rollup
 *
 * Route ordering note: static path /workflow-engine/analytics/tenant-overview is
 * declared first so it doesn't collide with /workflow-engine/:id/* in Nest's
 * matcher — see also workflow.controller.ts ordering pattern.
 */
@ApiTags('workflow-engine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine')
export class WorkflowAnalyticsController {
  constructor(private readonly svc: WorkflowAnalyticsService) {}

  // ─── tenant-wide (static, declared before :id) ─────────────

  @Get('analytics/tenant-overview')
  @ApiOperation({ summary: '租户级 KPI 汇总 (跨所有 workflow)' })
  tenantOverview(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    const d = clampDays(days, 7);
    return this.svc.tenantOverview(user.tenantId, d);
  }

  // ─── per-workflow ──────────────────────────────────────────

  @Get(':id/analytics/overview')
  @ApiOperation({ summary: '工作流分析仪表盘 - 一次取齐 KPI / 成功率 / 延迟 / Top 失败' })
  overview(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.overview(user.tenantId, id, clampDays(days, 7));
  }

  @Get(':id/analytics/kpi')
  kpi(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
    @Query('targetSuccessRate') tsr?: string,
  ) {
    const t = tsr ? Math.max(0.5, Math.min(0.9999, Number(tsr))) : 0.99;
    return this.svc.kpiStrip(user.tenantId, id, clampDays(days, 7), t);
  }

  @Get(':id/analytics/success-rate')
  successRate(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.successRateSeries(user.tenantId, id, clampDays(days, 14));
  }

  @Get(':id/analytics/latency')
  latency(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.latencyPercentiles(user.tenantId, id, clampDays(days, 14));
  }

  @Get(':id/analytics/top-nodes')
  topNodes(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
    @Query('limit') limit?: string,
  ) {
    const l = limit ? Math.max(1, Math.min(50, parseInt(limit, 10))) : 10;
    return this.svc.topFailingNodes(user.tenantId, id, clampDays(days, 14), l);
  }

  @Get(':id/analytics/failure-heatmap')
  failureHeatmap(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.failureHeatmap(user.tenantId, id, clampDays(days, 7));
  }

  @Get(':id/analytics/retry-heatmap')
  retryHeatmap(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.retryHeatmap(user.tenantId, id, clampDays(days, 7));
  }

  @Get(':id/analytics/cost-trend')
  costTrend(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.svc.costTrend(user.tenantId, id, clampDays(days, 30));
  }

  @Get(':id/analytics/dlq')
  dlq(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.dlqSize(user.tenantId, id);
  }
}

function clampDays(raw: string | undefined, def: number): number {
  if (!raw) return def;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.max(1, Math.min(90, n));
}
