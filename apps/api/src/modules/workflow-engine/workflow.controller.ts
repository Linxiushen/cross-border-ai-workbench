import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { WorkflowService } from './workflow.service';
import { ActionRegistryService } from './action-registry.service';
import { WorkflowValidatorService } from './workflow-validator.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { WorkflowDefinition } from './types';

@ApiTags('workflow-engine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine')
export class WorkflowController {
  constructor(
    private readonly svc: WorkflowService,
    private readonly registry: ActionRegistryService,
    private readonly validator: WorkflowValidatorService,
  ) {}

  /** 静态校验工作流定义(不保存)—— builder 实时校验 / 保存前 gate */
  @Post('validate')
  validate(@Body() body: { definition: WorkflowDefinition }) {
    return this.validator.validate(body?.definition ?? { nodes: [], edges: [] });
  }

  // catalog: builder UI 用
  @Get('actions')
  actions() {
    return this.registry.list().map((a) => ({
      type: a.type,
      description: a.description,
      paramsSchema: {
        ...a.paramsSchema,
        ...(['agent_loop', 'agent_converse', 'llm_classify', 'llm_extract', 'llm_score', 'llm_generate', 'critic', 'summarize', 'plan', 'llm_route', 'reflect'].includes(a.type) ? {
          connectionId: { type: 'string', required: false, description: '租户模型网关连接 ID；留空继承工作流配置' },
          modelId: { type: 'string', required: false, description: '网关模型 ID；留空使用连接默认模型' },
        } : {}),
      },
      avgDurationSec: (a as any).avgDurationSec ?? 1,
    }));
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user.tenantId);
  }

  // NOTE: Static-path routes (`runs/:runId`) must be declared BEFORE the
  // catch-all `@Get(':id')` so Express matches them first.
  @Get('runs/:runId')
  getRunEarly(@CurrentUser() user: AuthUser, @Param('runId') runId: string) {
    return this.svc.getRun(user.tenantId, runId);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.get(user.tenantId, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() body: { name: string; description?: string; definition: WorkflowDefinition },
  ) {
    return this.svc.create({ name: body.name, description: body.description, definition: body.definition, tenantId: user.tenantId, userId: user.userId });
  }

  @Put(':id/definition')
  updateDef(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { definition: WorkflowDefinition },
  ) {
    return this.svc.updateDefinition({ tenantId: user.tenantId, userId: user.userId, workflowId: id, definition: body.definition });
  }

  @Post(':id/activate/:version')
  activate(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('version') version: string) {
    return this.svc.activate(user.tenantId, id, parseInt(version, 10));
  }
  @Post(':id/pause')
  pause(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.pause(user.tenantId, id);
  }
  @Post(':id/archive')
  archive(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.archive(user.tenantId, id);
  }

  // Triggers
  @Post(':id/triggers')
  addTrigger(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { kind: any; config: any },
  ) {
    return this.svc.addTrigger({ tenantId: user.tenantId, workflowId: id, kind: body.kind, config: body.config });
  }
  @Delete(':id/triggers/:triggerId')
  removeTrigger(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('triggerId') triggerId: string) {
    return this.svc.removeTrigger(user.tenantId, id, triggerId);
  }

  // Run
  @Post(':id/run')
  runManual(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { inputs?: Record<string, any> } = {},
  ) {
    return this.svc.runManual(user.tenantId, user.userId, id, body.inputs ?? {});
  }

  @Get(':id/runs')
  listRuns(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('limit') limit?: string) {
    return this.svc.listRuns(user.tenantId, id, limit ? parseInt(limit, 10) : 50);
  }
}
