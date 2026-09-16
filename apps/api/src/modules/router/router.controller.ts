import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ModelRouterService, ModelTier } from './model-router.service';
import { RouterCron } from './router.cron';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../admin/admin.guard';

class DecideDto {
  @IsString() prompt!: string;
  @IsOptional() @IsIn(['haiku', 'sonnet', 'opus']) forcedTier?: ModelTier;
  @IsOptional() @IsIn(['fast', 'best']) hint?: 'fast' | 'best';
}

@ApiTags('router')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('router')
export class RouterController {
  constructor(private readonly router: ModelRouterService) {}

  @Post('decide')
  decide(@Body() dto: DecideDto) {
    return this.router.decide(dto.prompt, { forcedTier: dto.forcedTier, hint: dto.hint });
  }
}

@ApiTags('router-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/router')
export class RouterAdminController {
  constructor(
    private readonly router: ModelRouterService,
    private readonly cron: RouterCron,
  ) {}

  /**
   * 实际成本 vs 全 Opus 基线的省钱报表
   *   ?days=30        默认 30 天
   *   ?tenantId=<>    可选，按 tenant 切片
   */
  @Get('savings')
  savings(@Query('days') days?: string, @Query('tenantId') tenantId?: string) {
    return this.router.savingsReport(days ? parseInt(days, 10) : 30, tenantId);
  }

  /** 看板 series（走 rollup 表，前端画 cost trend chart） */
  @Get('daily-cost')
  dailyCost(@Query('days') days?: string, @Query('tenantId') tenantId?: string) {
    return this.router.dailyCostSeries(days ? parseInt(days, 10) : 30, tenantId);
  }

  /** 手动触发 rollup（补数 / 调试） */
  @Post('rollup')
  rollup(@Query('days') days?: string) {
    return this.cron.runNow(days ? parseInt(days, 10) : 7);
  }

  // ───── LLM 月度预算管理 ─────

  @Get('budgets')
  listBudgets() {
    return this.router.listBudgetsWithSpent();
  }

  @Delete('budgets/:tenantId')
  deleteBudget(@Param('tenantId') tenantId: string) {
    return this.router.deleteBudget(tenantId);
  }

  /** 推荐 soft/hard cap —— 拿历史 90 天投影 + buffer */
  @Get('budgets/:tenantId/recommend')
  recommendBudget(
    @Param('tenantId') tenantId: string,
    @Query('windowDays') windowDays?: string,
  ) {
    return this.router.recommendBudget(tenantId, windowDays ? parseInt(windowDays, 10) : 90);
  }

  @Post('budgets')
  setBudget(
    @Body()
    body: {
      tenantId: string;
      softCapUsd: number;
      hardCapUsd?: number | null;
      notifyEmail?: string | null;
    },
  ) {
    return this.router.setBudget(body);
  }

  /**
   * 按维度切片的成本面板。
   *   ?dimension=user|model|tenant
   *   ?days=7    最多 30
   *   ?tenantId=  可选过滤
   *   ?limit=50  最多 200
   * 排序：actualUsd desc —— 默认看"谁/什么 model 烧钱最多"
   */
  @Get('breakdown')
  breakdown(
    @Query('dimension') dimension: 'user' | 'model' | 'tenant' = 'model',
    @Query('days') days?: string,
    @Query('tenantId') tenantId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.router.breakdown({
      dimension,
      days: days ? parseInt(days, 10) : 7,
      tenantId,
      limit: limit ? parseInt(limit, 10) : 50,
    });
  }

  /** 看某 tenant 当下的预算消耗（实时算，不读 cache） */
  @Get('budget/:tenantId')
  async budgetStatus(@Param('tenantId') tenantId: string) {
    const decision = await this.router.checkBudget(tenantId, 'sonnet').catch((e) => ({
      error: e.message,
    }));
    return decision;
  }
}
