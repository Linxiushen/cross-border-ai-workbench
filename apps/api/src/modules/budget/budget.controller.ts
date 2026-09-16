import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BudgetService } from './budget.service';

/**
 * Budget controller —— JWT 守护 + tenant 范围。
 *
 * 重要：所有具体子路由（forecast / spent / fired）必须声明在 ':id' 通配之前，
 * 否则会被 NestJS 当成 id 参数捕获，产生 404。
 */
@ApiTags('budget')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('budget')
export class BudgetController {
  constructor(private readonly budget: BudgetService) {}

  // ─── specific routes first (避开 :id 捕获) ─────────────

  @Get('forecast')
  forecast(@Req() req: Request) {
    const user = userOf(req);
    return this.budget.forecast(user.tenantId);
  }

  @Get('spent')
  async spent(@Req() req: Request) {
    const user = userOf(req);
    const mtd = await this.budget.getMtdSpent(user.tenantId);
    const daily = await this.budget.getDailyCostThisMonth(user.tenantId);
    return { mtdSpentUsd: round4(mtd), daily };
  }

  @Get('fired')
  fired(@Req() req: Request, @Query('limit') limit?: string) {
    const user = userOf(req);
    return this.budget.listFiredAlerts(user.tenantId, {
      limit: limit ? parseInt(limit, 10) : 50,
    });
  }

  @Get('current')
  current(@Req() req: Request) {
    const user = userOf(req);
    return this.budget.getByPeriod(user.tenantId, 'month');
  }

  // ─── CRUD ─────────────────────────────────────────────

  @Get()
  list(@Req() req: Request) {
    return this.budget.listForTenant(userOf(req).tenantId);
  }

  @Post()
  upsert(
    @Req() req: Request,
    @Body() body: {
      periodKind?: string;
      monthlyLimitUsd: number;
      alertThresholds?: number[];
      notifyEmails?: string[];
      enabled?: boolean;
    },
  ) {
    return this.budget.upsert(userOf(req).tenantId, body);
  }

  @Put(':id')
  update(
    @Req() req: Request,
    @Param('id') _id: string,
    @Body() body: {
      monthlyLimitUsd: number;
      alertThresholds?: number[];
      notifyEmails?: string[];
      enabled?: boolean;
      periodKind?: string;
    },
  ) {
    // upsert 即可（按 periodKind 唯一）
    return this.budget.upsert(userOf(req).tenantId, body);
  }

  @Get(':id')
  getOne(@Req() req: Request, @Param('id') id: string) {
    return this.budget.getOne(userOf(req).tenantId, id);
  }

  @Delete(':id')
  remove(@Req() req: Request, @Param('id') id: string) {
    return this.budget.delete(userOf(req).tenantId, id);
  }
}

function userOf(req: Request): { tenantId: string; userId: string } {
  const user: any = (req as any).user ?? {};
  return {
    tenantId: user.tenantId,
    userId: user.userId ?? user.sub,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
