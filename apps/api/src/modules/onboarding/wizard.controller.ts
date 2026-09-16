import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { WizardService } from './wizard.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../../common/current-user.decorator';

class AdvanceDto {
  @IsInt() @Min(1) @Max(WizardService.TOTAL_STEPS) step!: number;
}

/**
 * Onboarding Wizard 控制器 —— 5 步首跑体验。
 *
 * 路由统一前缀 `/onboarding`（和老的 OnboardingController 同前缀，
 * 但路径互不重叠：老 controller 只有 GET /onboarding/progress）。
 *
 * 全部端点都走 JwtAuthGuard，state 是按用户拿的 —— tenantId 仅用来
 * 在首次创建 row 时填 tenant_id 字段，以及给 checklist 查 fallback。
 */
@ApiTags('onboarding')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('onboarding')
export class WizardController {
  constructor(private readonly wizard: WizardService) {}

  /** 当前用户的向导状态（首次访问会自动创建 row）。 */
  @Get('state')
  @ApiOperation({ summary: 'Get onboarding wizard state for current user' })
  state(@CurrentUser() user: AuthUser) {
    return this.wizard.state(user.userId, user.tenantId);
  }

  /** 5 项 checklist —— 每项带 done/pending；前端 banner 和 wizard 都用这个。 */
  @Get('checklist')
  @ApiOperation({ summary: 'Get 5-step checklist with done/pending per item' })
  checklist(@CurrentUser() user: AuthUser) {
    return this.wizard.checklist(user.userId, user.tenantId);
  }

  /** 标某步为完成，并把 currentStep 推进到下一步。 */
  @Post('advance')
  @ApiOperation({ summary: 'Mark a step as completed and advance' })
  advance(@CurrentUser() user: AuthUser, @Body() dto: AdvanceDto) {
    return this.wizard.advance(user.userId, user.tenantId, dto.step);
  }

  /** 一键完成 —— 把 5 步全部 done、completedAt=now。 */
  @Post('complete')
  @ApiOperation({ summary: 'Mark all steps as completed (skip remaining)' })
  complete(@CurrentUser() user: AuthUser) {
    return this.wizard.complete(user.userId, user.tenantId);
  }
}
