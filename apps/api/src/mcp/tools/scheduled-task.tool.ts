import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { PrismaService } from '../../common/prisma.service';
import { isValidCron, nextCronTimeUTC, describeCron, previewCron } from '../../modules/workflow-engine/triggers/cron-parser.util';

/**
 * 定时任务工具 —— 让用户在对话里设定"周期性自动跑的 Agent 任务"。
 * 复用已存在但一直没人跑的 ScheduledJob 表(id/tenant/user/name/cronExpr/prompt/enabled/next_run_at)。
 * 配套 ScheduledTaskRunner(每分钟扫到期任务→跑 Agent→结果落进一条新对话)。
 * cron 一律按 UTC 解释(北京时间 = UTC+8，如"每天北京时间9点"应写 `0 1 * * *`)。
 */

@Injectable()
export class ScheduleTaskTool implements MCPTool {
  constructor(private readonly prisma: PrismaService) {}
  readonly definition: MCPToolDefinition = {
    name: 'schedule_task',
    description:
      '创建一个周期性自动执行的 Agent 任务(到点自动把 prompt 当成一次新对话跑，结果存进历史)。' +
      '用于"每周一帮我跑一次品类调研"、"每天早上汇总我的广告表现"等。' +
      'cron 为标准 5 段 UTC 表达式(北京时间=UTC+8，如每天北京时间9点→`0 1 * * *`、每周一9点→`0 1 * * 1`)。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '任务名(给用户看)' },
        cron: { type: 'string', description: '5 段 cron 表达式(UTC)。如 `0 1 * * 1`=每周一 UTC01:00=北京09:00' },
        prompt: { type: 'string', description: '到点要让 Agent 执行的指令(像用户自己发的一句话)' },
      },
      required: ['name', 'cron', 'prompt'],
    },
    estimateCredits: () => 1,
  };
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const name = String(input?.name ?? '').trim();
    const cron = String(input?.cron ?? '').trim();
    const prompt = String(input?.prompt ?? '').trim();
    if (!name || !cron || !prompt) return { output: { error: 'name / cron / prompt 都必填。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '缺参数。' } };
    if (!isValidCron(cron)) return { output: { error: `cron 表达式无效：${cron}。需 5 段，如 "0 1 * * 1"。` }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '非法 cron。' } };
    const next = nextCronTimeUTC(cron, new Date());
    const job = await this.prisma.scheduledJob.create({
      data: { tenantId: ctx.tenantId, userId: ctx.userId, name, cronExpr: cron, prompt, enabled: true, nextRunAt: next },
    });
    return {
      output: {
        id: job.id, name, cron, schedule: describeCron(cron),
        nextRuns: previewCron(cron, 3).map((d) => d.toISOString()),
        note: `已创建定时任务「${name}」(${describeCron(cron)})。下次运行(UTC)：${next?.toISOString() ?? '—'}。到点会自动跑并把结果存进一条新对话。`,
      },
      creditsCharged: 1,
      provenance: { source: 'real', confidence: 1, note: '写入 ScheduledJob，由 runner 按 cron 执行。' },
    };
  }
}

@Injectable()
export class ListScheduledTasksTool implements MCPTool {
  constructor(private readonly prisma: PrismaService) {}
  readonly definition: MCPToolDefinition = {
    name: 'list_scheduled_tasks',
    description: '列出当前用户已设定的定时任务(名称/计划/下次运行/上次运行/启用状态)。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: {} },
    estimateCredits: () => 1,
  };
  async execute(_input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const jobs = await this.prisma.scheduledJob.findMany({ where: { tenantId: ctx.tenantId, userId: ctx.userId }, orderBy: { createdAt: 'desc' }, take: 50 });
    return {
      output: {
        count: jobs.length,
        tasks: jobs.map((j) => ({ id: j.id, name: j.name, cron: j.cronExpr, schedule: describeCron(j.cronExpr), enabled: j.enabled, nextRunAt: j.nextRunAt?.toISOString() ?? null, lastRunAt: j.lastRunAt?.toISOString() ?? null, prompt: j.prompt.slice(0, 80) })),
      },
      creditsCharged: 1,
      provenance: { source: 'real', confidence: 1, note: '读取 ScheduledJob。' },
    };
  }
}

@Injectable()
export class CancelScheduledTaskTool implements MCPTool {
  constructor(private readonly prisma: PrismaService) {}
  readonly definition: MCPToolDefinition = {
    name: 'cancel_scheduled_task',
    description: '取消(删除)一个定时任务，按 id。先用 list_scheduled_tasks 拿 id。',
    avgDurationSec: 1, preferredTier: 'haiku', complexity: 'low',
    input_schema: { type: 'object', properties: { id: { type: 'string', description: '任务 id' } }, required: ['id'] },
    estimateCredits: () => 1,
  };
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const id = String(input?.id ?? '');
    const job = await this.prisma.scheduledJob.findUnique({ where: { id } });
    if (!job || job.tenantId !== ctx.tenantId || job.userId !== ctx.userId) {
      return { output: { error: '找不到该任务或无权操作。' }, creditsCharged: 0, provenance: { source: 'real', confidence: 1, note: '越权/不存在。' } };
    }
    await this.prisma.scheduledJob.delete({ where: { id } });
    return { output: { id, name: job.name, cancelled: true, note: `已取消定时任务「${job.name}」。` }, creditsCharged: 1, provenance: { source: 'real', confidence: 1, note: '删除 ScheduledJob。' } };
  }
}

export const SCHEDULED_TASK_TOOLS = [ScheduleTaskTool, ListScheduledTasksTool, CancelScheduledTaskTool];
