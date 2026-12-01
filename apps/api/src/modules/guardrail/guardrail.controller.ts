import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { GuardrailService } from './guardrail.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import type { GuardrailPolicy } from './guardrail-pipeline.service';
import type { GuardContext } from './guards/types';

@ApiTags('guardrail')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('guardrail')
export class GuardrailController {
  constructor(private readonly svc: GuardrailService) {}

  /** 列出所有可用 guard（配 policy 时选） */
  @Get('guards')
  guards() {
    return this.svc.listGuards();
  }

  /** 试跑：给文本 + guard 映射，不落库直接看裁决（前端调试用） */
  @Post('dry-run')
  dryRun(@Body() body: { text: string; guards: GuardrailPolicy; context?: GuardContext }) {
    return this.svc.dryRun(body.text ?? '', body.guards ?? {}, body.context ?? {});
  }

  /** 正式评估：用租户 policy 跑 + 落审计 */
  @Post('evaluate')
  evaluate(
    @CurrentUser() user: AuthUser,
    @Body() body: { text: string; source?: string; policyId?: string; context?: Partial<GuardContext> },
  ) {
    return this.svc.evaluate({
      tenantId: user.tenantId,
      userId: user.userId,
      text: body.text,
      source: body.source,
      policyId: body.policyId,
      extraContext: body.context,
    });
  }

  // ─── policy CRUD ───

  @Get('policies')
  listPolicies(@CurrentUser() user: AuthUser) {
    return this.svc.listPolicies(user.tenantId);
  }

  @Post('policies')
  createPolicy(
    @CurrentUser() user: AuthUser,
    @Body()
    body: {
      name: string;
      description?: string;
      guards: GuardrailPolicy;
      bannedPhrases?: string[];
      competitorNames?: string[];
      isDefault?: boolean;
    },
  ) {
    return this.svc.createPolicy({ name: body.name, description: body.description, guards: body.guards, bannedPhrases: body.bannedPhrases, competitorNames: body.competitorNames, isDefault: body.isDefault, tenantId: user.tenantId });
  }

  @Patch('policies/:id')
  updatePolicy(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.updatePolicy(user.tenantId, id, body);
  }

  @Delete('policies/:id')
  deletePolicy(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.deletePolicy(user.tenantId, id);
  }

  // ─── 审计 ───

  @Get('violations')
  violations(
    @CurrentUser() user: AuthUser,
    @Query('action') action?: string,
    @Query('limit') limit?: string,
  ) {
    return this.svc.listViolations(user.tenantId, { action, limit: limit ? parseInt(limit, 10) : 100 });
  }

  @Get('violations/stats')
  stats(@CurrentUser() user: AuthUser, @Query('days') days?: string) {
    return this.svc.violationStats(user.tenantId, days ? parseInt(days, 10) : 30);
  }
}
