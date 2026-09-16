import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../../common/current-user.decorator';
import { WorkflowDlqService } from './dlq.service';
import { WorkflowService } from '../workflow.service';

/**
 * Dead-letter queue REST surface (Stream A).
 *
 *   GET    /workflow-engine/dlq                  list (?status, ?workflowId, ?limit)
 *   GET    /workflow-engine/dlq/stats            counts per status
 *   GET    /workflow-engine/dlq/:id              one
 *   POST   /workflow-engine/dlq/:id/resolve      mark resolved
 *   POST   /workflow-engine/dlq/:id/discard      mark discarded
 *   POST   /workflow-engine/dlq/:id/replay       trigger a new run (inputs carried over)
 *
 * Static routes are declared BEFORE parameterized routes so Nest path
 * resolution doesn't shadow `/dlq/stats` with `/dlq/:id`.
 */
@ApiTags('workflow-engine-dlq')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('workflow-engine/dlq')
export class WorkflowDlqController {
  constructor(
    private readonly dlq: WorkflowDlqService,
    private readonly workflows: WorkflowService,
  ) {}

  @Get('stats')
  @ApiOperation({ summary: 'DLQ counts per status' })
  stats(@CurrentUser() user: AuthUser) {
    return this.dlq.stats(user.tenantId);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query('status') status?: string,
    @Query('workflowId') workflowId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.dlq.list(user.tenantId, {
      status,
      workflowId,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dlq.get(user.tenantId, id);
  }

  @Post(':id/resolve')
  resolve(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dlq.resolve(user.tenantId, id);
  }

  @Post(':id/discard')
  discard(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dlq.discard(user.tenantId, id);
  }

  @Post(':id/replay')
  @ApiOperation({ summary: 'Replay a DLQ entry — creates a new run with the original inputs' })
  async replay(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { overrides?: Record<string, any> } = {},
  ) {
    const entry = await this.dlq.get(user.tenantId, id);
    // Run the workflow fresh; merge any caller overrides over the stored inputs.
    const baseInputs = (entry.run?.inputs as any) ?? {};
    const inputs = { ...baseInputs, ...(body.overrides ?? {}) };
    const result = await this.workflows.runManual(
      user.tenantId,
      user.userId,
      entry.workflowId,
      inputs,
    );
    await this.dlq.markReplaying(user.tenantId, id, result.runId);
    return { dlqId: id, replayRunId: result.runId, status: result.status };
  }
}
