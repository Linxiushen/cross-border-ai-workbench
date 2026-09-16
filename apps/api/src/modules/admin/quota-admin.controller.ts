import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Min, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from './admin.guard';
import { QuotaService } from '../../common/quota/quota.service';

class UpsertPolicyDto {
  @IsString() @MaxLength(64) tenantId!: string;
  @IsString() @MaxLength(128) target!: string;
  @IsInt() @Min(1) windowSeconds!: number;
  @IsInt() @Min(1) maxCalls!: number;
}

class UpdatePolicyDto {
  @IsInt() @Min(1) windowSeconds!: number;
  @IsInt() @Min(1) maxCalls!: number;
}

/**
 * Admin-only controller for ToolQuotaPolicy + QuotaViolation.
 *
 * Routes (all guarded by JwtAuthGuard + AdminGuard):
 *   GET    /admin/quotas/policies              list/filter policies
 *   POST   /admin/quotas/policies              upsert (create or replace caps)
 *   PUT    /admin/quotas/policies/:id          edit windowSeconds / maxCalls
 *   POST   /admin/quotas/policies/:id/reset    zero the currentWindow bucket
 *   DELETE /admin/quotas/policies/:id          remove policy (back to open)
 *   GET    /admin/quotas/violations            recent denied attempts
 *   GET    /admin/quotas/violations/stats      grouped-by-target last 24h
 *
 * Intentionally **not** tenant-scoped — this is a cross-tenant control plane.
 * AdminGuard already restricts access to allow-listed operator emails.
 */
@ApiTags('admin-quota')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/quotas')
export class QuotaAdminController {
  constructor(private readonly quota: QuotaService) {}

  @Get('policies')
  @ApiOperation({ summary: '列出限额策略（可按 tenantId / target 过滤）' })
  listPolicies(
    @Query('tenantId') tenantId?: string,
    @Query('target') target?: string,
    @Query('limit') limit?: string,
  ) {
    return this.quota.listPolicies({
      tenantId,
      target,
      limit: limit ? Math.min(parseInt(limit, 10) || 100, 500) : 100,
    });
  }

  @Post('policies')
  @ApiOperation({ summary: '新增 / 覆写一个 (tenantId, target) 限额' })
  upsert(@Body() dto: UpsertPolicyDto) {
    return this.quota.upsertPolicy(dto);
  }

  @Put('policies/:id')
  @ApiOperation({ summary: '调整已有策略的窗口长度或上限' })
  async update(@Param('id') id: string, @Body() dto: UpdatePolicyDto) {
    const policies = await this.quota.listPolicies({});
    const target = policies.find((p) => p.id === id);
    if (!target) return { ok: false, reason: 'not_found' };
    return this.quota.upsertPolicy({
      tenantId: target.tenantId,
      target: target.target,
      windowSeconds: dto.windowSeconds,
      maxCalls: dto.maxCalls,
    });
  }

  @Post('policies/:id/reset')
  @ApiOperation({ summary: '将该策略的当前窗口计数清零' })
  reset(@Param('id') id: string) {
    return this.quota.resetWindow(id);
  }

  @Delete('policies/:id')
  @ApiOperation({ summary: '删除策略（恢复为该 target 默认放行）' })
  remove(@Param('id') id: string) {
    return this.quota.deletePolicy(id);
  }

  @Get('violations')
  @ApiOperation({ summary: '最近被拒绝的调用记录（可按 tenantId / target 过滤）' })
  listViolations(
    @Query('tenantId') tenantId?: string,
    @Query('target') target?: string,
    @Query('limit') limit?: string,
  ) {
    return this.quota.listViolations({
      tenantId,
      target,
      limit: limit ? Math.min(parseInt(limit, 10) || 100, 500) : 100,
    });
  }

  @Get('violations/stats')
  @ApiOperation({ summary: '按 target 聚合的违规次数（默认最近 24 小时）' })
  stats(@Query('hours') hours?: string) {
    const h = hours ? Math.min(parseInt(hours, 10) || 24, 24 * 30) : 24;
    return this.quota.violationStats(h);
  }
}
