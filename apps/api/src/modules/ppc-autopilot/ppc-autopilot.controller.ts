import {
  Body, Controller, Get, Param, Post, Query, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';
import { PpcAutopilotService } from './ppc-autopilot.service';
import {
  CreateGoalDto, HarvestNegativesDto, ListDecisionsQueryDto,
} from './dto/ppc-autopilot.dto';

@ApiTags('ppc-autopilot')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('ppc/autopilot')
export class PpcAutopilotController {
  constructor(private readonly svc: PpcAutopilotService) {}

  // ─── Goals ───

  @Post('goals')
  @Idempotent({ ttl: '24h', endpoint: 'POST /v1/ppc/autopilot/goals' })
  @ApiOperation({ summary: '创建 PPC 自动驾驶目标 (ACoS / TOS / Sales)' })
  createGoal(@CurrentUser() user: AuthUser, @Body() dto: CreateGoalDto) {
    return this.svc.createGoal(user.tenantId, dto);
  }

  @Get('goals')
  @ApiOperation({ summary: '列出所有目标（含当前指标 vs 目标）' })
  listGoals(@CurrentUser() user: AuthUser) {
    return this.svc.listGoals(user.tenantId);
  }

  @Post('goals/:id/run')
  @ApiOperation({ summary: '手动触发单个目标的决策 tick（同 workflow ppc_autopilot_tick）' })
  async runGoal(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const decisions = await this.svc.tickGoal(user.tenantId, id);
    return {
      decisionsCreated: decisions.length,
      decisionsApplied: decisions.filter((d) => d.status === 'applied').length,
      decisionsPending: decisions.filter((d) => d.status === 'pending').length,
      decisions,
    };
  }

  // ─── Decisions ───

  @Get('decisions')
  @ApiOperation({ summary: '决策审计日志（支持按 goalId / status 过滤）' })
  listDecisions(@CurrentUser() user: AuthUser, @Query() query: ListDecisionsQueryDto) {
    return this.svc.listDecisions(user.tenantId, query);
  }

  @Post('decisions/:id/approve')
  @ApiOperation({ summary: '审批通过待定的高风险决策（触发 apply）' })
  async approve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const r = await this.svc.applyDecision(user.tenantId, id);
    return { id, appliedAt: r.appliedAt };
  }

  @Post('decisions/:id/reject')
  @ApiOperation({ summary: '拒绝待定的决策（不会应用）' })
  async reject(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.svc.rejectDecision(user.tenantId, id);
    return { id, status: 'rejected' };
  }

  // ─── Negative-term harvester ───

  @Post('negatives/harvest')
  @ApiOperation({ summary: 'LLM 分析最近 N 天搜索词，产出否定词提案' })
  harvestNegatives(@CurrentUser() user: AuthUser, @Body() dto: HarvestNegativesDto) {
    return this.svc.harvestNegatives(user.tenantId, dto.campaignId, dto.lookbackDays);
  }
}
