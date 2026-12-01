import { BadRequestException, Body, Controller, Delete, Get, Optional, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AgentService } from './agent.service';
import { ConverseDto } from './dto/converse.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { MCPRegistry } from '../../mcp/mcp.registry';
import { ApprovalService } from './runtime/approval.service';
import { ToolChainService } from './runtime/tool-chain.service';
import { ToolPrunerService } from './runtime/tool-pruner.service';
import { PlanStepRollupService } from './runtime/plan-step-rollup.service';
import { AdminGuard } from '../admin/admin.guard';
import { PrismaService } from '../../common/prisma.service';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';
import { Quota } from '../../common/quota/quota.decorator';
import { AgentCapabilitiesService } from '../agent-capabilities/agent-capabilities.service';
import { resolveAgentSelection } from '../agent-capabilities/agent-profiles';
import { ApprovalBatchDto, ApprovalNoteDto } from './dto/approval-decision.dto';

@ApiTags('agent-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/agent')
export class AgentAdminController {
  constructor(
    private readonly approval: ApprovalService,
    private readonly toolChain: ToolChainService,
    private readonly pruner: ToolPrunerService,
    private readonly prisma: PrismaService,
    private readonly rollup: PlanStepRollupService,
  ) {}

  /** 本租户所有 pending tool approval 请求 */
  @Get('approvals/pending')
  pending(@CurrentUser() user: AuthUser) {
    return this.approval.listPendingForTenant(user.tenantId);
  }

  /** 批量审批（全 approve 或全 reject） */
  @Post('approvals/batch')
  batch(
    @CurrentUser() user: AuthUser,
    @Body() body: ApprovalBatchDto,
  ) {
    return this.approval.decideMany({
      ids: body.ids,
      tenantId: user.tenantId,
      allowTenantAdmin: true,
      status: body.status,
      decidedBy: user.userId,
      note: body.note,
    });
  }

  /** 工具链 stats —— 看哪些 (prev → next) 最常发生，找产品/workflow 优化点 */
  @Get('tool-chain/report')
  chainReport(@Query('limit') limit?: string) {
    return this.toolChain.report(limit ? parseInt(limit, 10) : 50);
  }

  /** 清 hint 缓存（改了规则想立即生效） */
  @Post('tool-chain/invalidate')
  chainInvalidate() {
    this.toolChain.invalidateHints();
    return { ok: true };
  }

  /** Tool pruner 统计：累计省下的 input token + 每个工具的 kept/dropped 计数 */
  @Get('tool-pruner/stats')
  prunerStats() {
    return this.pruner.getStats();
  }

  /**
   * Plan step P95 / 趋势：按 tool_name 聚合最近 N 天的 done 步骤耗时。
   * SQL 用 percentile_cont 算 P50/P95 —— ops 一眼看哪个 tool 平均/极端最慢。
   */
  @Get('plan-step/p95')
  async planStepP95(@Query('days') days?: string) {
    const window = Math.min(days ? parseInt(days, 10) : 7, 90);
    const since = new Date(Date.now() - window * 86400_000);
    const rows = await this.prisma.$queryRaw<Array<{
      tool_name: string;
      count: bigint;
      p50: number;
      p95: number;
      p99: number;
      max: number;
      avg: number;
    }>>`
      SELECT
        tool_name,
        COUNT(*)::bigint AS count,
        percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms)::int AS p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::int AS p95,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms)::int AS p99,
        MAX(duration_ms) AS max,
        AVG(duration_ms)::int AS avg
      FROM plan_step_traces
      WHERE status = 'done' AND duration_ms > 0 AND created_at >= ${since}
      GROUP BY tool_name
      ORDER BY p95 DESC
    `;
    return {
      windowDays: window,
      byTool: rows.map((r) => ({
        toolName: r.tool_name,
        count: Number(r.count),
        p50Ms: r.p50,
        p95Ms: r.p95,
        p99Ms: r.p99,
        maxMs: r.max,
        avgMs: r.avg,
      })),
    };
  }

  /** 长期 P95 趋势（走 plan_step_daily_p95 rollup 表，最多 180 天） */
  @Get('plan-step/series')
  planStepSeries(@Query('days') days?: string, @Query('tool') toolName?: string) {
    return this.rollup.series({ days: days ? parseInt(days, 10) : 30, toolName });
  }

  /** 手动触发 rollup + purge（运维补数 / 调试） */
  @Post('plan-step/rollup')
  async planStepRollup(@Query('days') days?: string) {
    const rolled = await this.rollup.rollup(days ? parseInt(days, 10) : 7);
    const purged = await this.rollup.purgeOld(90);
    return { rolled, purged };
  }

  /**
   * Reflective: 列出最近的 tool invocation rationale。
   * 帮 admin 抓 "为什么 agent 调了 X 工具" 的样本，调优 system prompt 或工具描述。
   */
  @Get('rationale/recent')
  async rationaleRecent(@Query('tool') tool?: string, @Query('limit') limit?: string) {
    const lim = Math.min(limit ? parseInt(limit, 10) : 50, 200);
    const rows = await this.prisma.toolInvocationRationale.findMany({
      where: tool ? { toolName: tool } : {},
      orderBy: { id: 'desc' },
      take: lim,
    });
    return rows.map((r) => ({
      id: r.id.toString(),
      toolName: r.toolName,
      conversationId: r.conversationId,
      rationale: r.rationale,
      toolInputDigest: r.toolInputDigest,
      createdAt: r.createdAt,
    }));
  }
}

@ApiTags('agent')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('agent')
export class AgentController {
  constructor(
    private readonly agent: AgentService,
    private readonly registry: MCPRegistry,
    private readonly approval: ApprovalService,
    @Optional() private readonly capabilities?: AgentCapabilitiesService,
  ) {}

  @Get('capabilities')
  capabilitiesCatalog(@CurrentUser() user: AuthUser) {
    return this.capabilities!.list(user.tenantId);
  }

  @Get('tools')
  listTools() {
    return { tools: this.registry.list() };
  }

  @Get('conversations')
  listConversations(@CurrentUser() user: AuthUser) {
    return this.agent.listConversations(user.tenantId, user.userId);
  }

  @Get('conversations/:id/messages')
  listMessages(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.listMessages(user.tenantId, user.userId, id);
  }

  @Delete('conversations/:id')
  deleteConversation(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.deleteConversation(user.tenantId, user.userId, id);
  }

  /**
   * SSE 流式对话端点。
   * 请求: POST /api/v1/agent/converse  body: ConverseDto
   * 响应: text/event-stream，每个事件 `data: <AgentEvent JSON>\n\n`
   */
  // Each converse is an expensive multi-step LLM run — cap per-IP to blunt a
  // cost-bomb DoS (the credit balance is post-hoc and can go negative, so it's
  // not a hard backstop on its own). Generous enough for normal chatting.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('converse')
  @Quota({ target: 'agent.converse' })
  @Idempotent({ ttl: '24h', endpoint: 'POST /agent/converse', storeBody: false })
  async converse(
    @CurrentUser() user: AuthUser,
    @Body() dto: ConverseDto,
    @Res() res: Response,
  ) {
    if (dto.modelId && !dto.connectionId) throw new BadRequestException('选择模型前请先选择模型连接');
    if (dto.taskId && !dto.connectionId) throw new BadRequestException('执行项目任务前请先连接真实模型，演示模式不能交付任务');
    if ((dto.profileId || dto.skillKeys?.length) && !dto.connectionId) throw new BadRequestException('使用 Agent 类型或技能前请先选择模型连接');
    resolveAgentSelection(dto.profileId, dto.skillKeys);
    if (res.destroyed || res.writableEnded) return;
    const taskConversationId = dto.taskId ? await this.agent.taskConversationId(user.tenantId, user.userId, dto.taskId, dto.conversationId) : undefined;
    if (res.destroyed || res.writableEnded) return;
    const conversation = await this.agent.getOrCreateConversation(user.tenantId, user.userId, dto.conversationId ?? taskConversationId);
    if (res.destroyed || res.writableEnded) return;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    // 关键: 关掉 Nagle 算法。否则真实 LLM 的快速小块 text_delta 会被 TCP 合并成
    // 一大坨再发出 → 前端看起来"一下子全出来"而不是逐字流式(mock 因为有人工
    // 延迟反而每块都单独 flush,所以之前看着是流式的)。
    res.socket?.setNoDelay(true);

    const send = (event: any) => {
      res.write(`data: ${JSON.stringify({ conversationId: conversation.id, ...event })}\n\n`);
      // 主动 flush(若启用了 compression 中间件会提供 .flush);无则 no-op。
      (res as any).flush?.();
    };
    const keepAlive = setInterval(() => res.write(`: keepalive\n\n`), 15000);

    const stream$ = this.agent.converse({
      conversationId: conversation.id,
      tenantId: user.tenantId,
      userId: user.userId,
      userText: dto.text,
      taskId: dto.taskId,
      attachments: dto.attachments,
      connectionId: dto.connectionId,
      modelId: dto.modelId,
      profileId: dto.profileId,
      skillKeys: dto.skillKeys,
    });

    const sub = stream$.subscribe({
      next: send,
      error: (err) => {
        send({ type: 'tool_error', error: err?.message || '任务执行失败，请重试' });
        send({ type: 'done' });
        clearInterval(keepAlive);
        res.end();
      },
      complete: () => {
        clearInterval(keepAlive);
        res.end();
      },
    });

    res.on('close', () => {
      sub.unsubscribe();
      clearInterval(keepAlive);
    });
  }

  // ─── Conversation forking

  @Post('conversations/:id/fork')
  fork(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) conversationId: string,
    @Body('atMessageId', ParseUUIDPipe) atMessageId: string,
    @Body('title') title?: string,
  ) {
    return this.agent.forkConversation({
      tenantId: user.tenantId,
      userId: user.userId,
      conversationId,
      atMessageId,
      title,
    });
  }

  @Get('conversations/:id/forks')
  listForks(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) conversationId: string) {
    return this.agent.listForks(user.tenantId, user.userId, conversationId);
  }

  // ─── HITL approval endpoints

  @Get('conversations/:id/approvals')
  pendingApprovals(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) conversationId: string) {
    return this.approval.listPendingForConversation(user.tenantId, user.userId, conversationId);
  }

  @Post('approvals/:approvalId/approve')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @Body() body: ApprovalNoteDto = {},
  ) {
    return this.approval.decide({ approvalId, tenantId: user.tenantId, status: 'approved', decidedBy: user.userId, note: body.note });
  }

  @Post('approvals/:approvalId/reject')
  reject(
    @CurrentUser() user: AuthUser,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @Body() body: ApprovalNoteDto = {},
  ) {
    return this.approval.decide({ approvalId, tenantId: user.tenantId, status: 'rejected', decidedBy: user.userId, note: body.note });
  }
}
