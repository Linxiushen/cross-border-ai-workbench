import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';
import { WorkflowAlertRuleService } from './alert-rule.service';
import { AlertRuleInput } from './alert-rule.types';

/**
 * Workflow alert-rule CRUD + history + manual evaluate.
 *
 * Routes
 *   GET    /workflow-engine/alert-rules                     list all rules (?workflowId)
 *   GET    /workflow-engine/alert-rules/presets             kind-preset defaults for UI
 *   GET    /workflow-engine/alert-rules/firings             firing history (?ruleId, ?workflowId)
 *   POST   /workflow-engine/alert-rules                     create
 *   GET    /workflow-engine/alert-rules/:id                 get one
 *   PUT    /workflow-engine/alert-rules/:id                 full update
 *   PATCH  /workflow-engine/alert-rules/:id/toggle          enable/disable
 *   POST   /workflow-engine/alert-rules/:id/evaluate        evaluate now (no commit)
 *   DELETE /workflow-engine/alert-rules/:id                 delete
 *
 * Route ordering note: every static `/alert-rules/<static>` route is declared
 * before `/alert-rules/:id` so Nest doesn't shadow them with the param matcher.
 */
@ApiTags('workflow-engine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine/alert-rules')
export class WorkflowAlertRuleController {
  constructor(private readonly svc: WorkflowAlertRuleService) {}

  @Get('presets')
  @ApiOperation({ summary: '获取告警规则种类预设 (用于表单默认值)' })
  presets() {
    return this.svc.presets();
  }

  @Get('firings')
  @ApiOperation({ summary: '告警触发历史 (可按 ruleId / workflowId 过滤)' })
  firings(
    @CurrentUser() user: AuthUser,
    @Query('ruleId') ruleId?: string,
    @Query('workflowId') workflowId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.svc.listFirings(user.tenantId, {
      ruleId,
      workflowId,
      limit: limit ? Math.max(1, Math.min(200, parseInt(limit, 10))) : 50,
    });
  }

  @Get()
  @ApiOperation({ summary: '告警规则列表 (可按 workflowId 过滤)' })
  list(@CurrentUser() user: AuthUser, @Query('workflowId') workflowId?: string) {
    return this.svc.list(user.tenantId, workflowId ?? null);
  }

  @Post()
  @ApiOperation({ summary: '新建告警规则' })
  create(@CurrentUser() user: AuthUser, @Body() body: AlertRuleInput) {
    return this.svc.create(user.tenantId, user.userId, body);
  }

  @Get(':id')
  @ApiOperation({ summary: '单条告警规则' })
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.get(user.tenantId, id);
  }

  @Put(':id')
  @ApiOperation({ summary: '更新告警规则' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: Partial<AlertRuleInput>,
  ) {
    return this.svc.update(user.tenantId, id, body);
  }

  @Patch(':id/toggle')
  @ApiOperation({ summary: '启用 / 暂停告警规则' })
  toggle(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { enabled: boolean },
  ) {
    return this.svc.toggle(user.tenantId, id, !!body.enabled);
  }

  @Post(':id/evaluate')
  @ApiOperation({ summary: '立即评估告警规则 (不触发通知)' })
  evaluate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.evaluate(user.tenantId, id, { commit: false });
  }

  @Delete(':id')
  @ApiOperation({ summary: '删除告警规则' })
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.remove(user.tenantId, id);
  }
}
