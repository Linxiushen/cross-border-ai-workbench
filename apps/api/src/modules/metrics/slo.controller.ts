import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';
import { SloService } from './slo.service';

/**
 * SloController —— GET /admin/slo
 *
 * Admin-only operator view. Returns:
 *   - 全站请求 RPS / 错误率 / p50,p95,p99 (last hour & 24h)
 *   - 按 route 聚合的明细
 *   - top-10 慢路由
 *
 * 数据源优先级: prom registry → AgentRunTrace → mock fallback。
 */
@ApiTags('admin-slo')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/slo')
export class SloController {
  constructor(private readonly slo: SloService) {}

  @Get()
  @ApiOperation({ summary: '获取 SLO 概览（错误率 / 延迟分位 / RPS / top slow）' })
  async overview() {
    return this.slo.overview();
  }
}
