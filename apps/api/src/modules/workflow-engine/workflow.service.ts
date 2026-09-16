import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { WorkflowExecutorService } from './executor.service';
import { WorkflowDefinition, planExecution } from './types';

@Injectable()
export class WorkflowService {
  private readonly logger = new Logger(WorkflowService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: WorkflowExecutorService,
  ) {}

  // ─── CRUD ───

  async create(input: { tenantId: string; userId: string; name: string; description?: string; definition: WorkflowDefinition }) {
    // 验证 DAG 无环
    planExecution(input.definition);
    return this.prisma.$transaction(async (tx) => {
      const wf = await tx.workflow.create({
        data: {
          tenantId: input.tenantId,
          userId: input.userId,
          name: input.name,
          description: input.description,
          status: 'draft',
        },
      });
      await tx.workflowVersion.create({
        data: {
          workflowId: wf.id,
          version: 1,
          definition: input.definition as any,
          createdBy: input.userId,
        },
      });
      return wf;
    });
  }

  async list(tenantId: string) {
    return this.prisma.workflow.findMany({
      where: { tenantId, status: { not: 'archived' } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
  }

  async get(tenantId: string, id: string) {
    const wf = await this.prisma.workflow.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' }, take: 5 }, triggers: true },
    });
    if (!wf || wf.tenantId !== tenantId) throw new NotFoundException();
    return wf;
  }

  /** 提交新 version，自动 version+1；不立即激活 */
  async updateDefinition(input: { tenantId: string; userId: string; workflowId: string; definition: WorkflowDefinition }) {
    planExecution(input.definition); // 早 fail
    const wf = await this.get(input.tenantId, input.workflowId);
    const latest = await this.prisma.workflowVersion.findFirst({
      where: { workflowId: wf.id },
      orderBy: { version: 'desc' },
    });
    return this.prisma.workflowVersion.create({
      data: {
        workflowId: wf.id,
        version: (latest?.version ?? 0) + 1,
        definition: input.definition as any,
        createdBy: input.userId,
      },
    });
  }

  /** 把某 version 设为 active 并 status=active */
  async activate(tenantId: string, workflowId: string, version: number) {
    await this.get(tenantId, workflowId); // 鉴权
    const v = await this.prisma.workflowVersion.findUnique({
      where: { workflowId_version: { workflowId, version } as any },
    });
    if (!v) throw new NotFoundException(`version ${version} not found`);
    return this.prisma.workflow.update({
      where: { id: workflowId },
      data: { activeVersion: version, status: 'active' },
    });
  }

  async pause(tenantId: string, workflowId: string) {
    await this.get(tenantId, workflowId);
    return this.prisma.workflow.update({ where: { id: workflowId }, data: { status: 'paused' } });
  }
  async archive(tenantId: string, workflowId: string) {
    await this.get(tenantId, workflowId);
    return this.prisma.workflow.update({ where: { id: workflowId }, data: { status: 'archived' } });
  }

  // ─── Triggers ───

  async addTrigger(input: { tenantId: string; workflowId: string; kind: 'manual' | 'cron' | 'webhook' | 'event' | 'webhook_inbound'; config: any }) {
    const wf = await this.get(input.tenantId, input.workflowId);
    let nextFireAt: Date | null = null;
    if (input.kind === 'cron') {
      nextFireAt = computeNextCronTime(input.config?.expression);
    }
    return this.prisma.workflowTrigger.create({
      data: {
        workflowId: wf.id,
        kind: input.kind as any,
        config: input.config,
        nextFireAt,
      },
    });
  }

  async removeTrigger(tenantId: string, workflowId: string, triggerId: string) {
    await this.get(tenantId, workflowId);
    await this.prisma.workflowTrigger.deleteMany({ where: { id: triggerId, workflowId } });
    return { deleted: true };
  }

  // ─── Run ───

  async runManual(tenantId: string, userId: string, workflowId: string, inputs: Record<string, any> = {}) {
    const wf = await this.get(tenantId, workflowId);
    const version = await this.prisma.workflowVersion.findUnique({
      where: { workflowId_version: { workflowId: wf.id, version: wf.activeVersion } as any },
    });
    if (!version) throw new BadRequestException('no active version');
    return this.executor.runWorkflow({
      workflowId: wf.id,
      versionId: version.id,
      tenantId,
      triggeredBy: userId,
      inputs,
      definition: version.definition as any,
    });
  }

  /**
   * Stream B — Trigger-side helper used by inbound webhook, event bus, manual
   * trigger management.
   *
   * Differs from `runManual` in that it does NOT require an authenticated user
   * context: the workflow's tenant is read from the row itself, and `triggeredBy`
   * is synthesized from the trigger kind (e.g. `webhook:trigger-abc`).
   *
   * Returns `{ runId, status, outputs }` from the executor — webhook receivers
   * forward `runId` back to the caller; the event subscriber discards it.
   *
   * Throws NotFound when the workflow doesn't exist, BadRequest when it has no
   * active version (so a webhook hitting a draft workflow fails fast with a
   * useful message rather than silently dropping the payload).
   */
  async runManually(
    workflowId: string,
    inputs: Record<string, any> = {},
    opts: { triggerKind?: string; triggerId?: string; triggeredBy?: string } = {},
  ) {
    const wf = await this.prisma.workflow.findUnique({ where: { id: workflowId } });
    if (!wf) throw new NotFoundException('workflow not found');
    if (wf.status !== 'active') {
      throw new BadRequestException(`workflow ${workflowId} is ${wf.status}, refusing to fire`);
    }
    const version = await this.prisma.workflowVersion.findUnique({
      where: { workflowId_version: { workflowId: wf.id, version: wf.activeVersion } as any },
    });
    if (!version) throw new BadRequestException('no active version');
    const triggeredBy = opts.triggeredBy
      ?? (opts.triggerKind && opts.triggerId
        ? `${opts.triggerKind}:${opts.triggerId}`
        : opts.triggerKind ?? 'trigger');
    return this.executor.runWorkflow({
      workflowId: wf.id,
      versionId: version.id,
      tenantId: wf.tenantId,
      triggeredBy,
      inputs,
      definition: version.definition as any,
    });
  }

  async listRuns(tenantId: string, workflowId: string, limit = 50) {
    await this.get(tenantId, workflowId);
    return this.prisma.workflowRun.findMany({
      where: { workflowId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 200),
    });
  }

  async getRun(tenantId: string, runId: string) {
    const run = await this.prisma.workflowRun.findUnique({
      where: { id: runId },
      include: { steps: { orderBy: { startedAt: 'asc' } } },
    });
    if (!run || run.tenantId !== tenantId) throw new NotFoundException();
    return run;
  }
}

/**
 * 简版 cron 下次触发时间计算 —— 仅支持 5-字段标准 cron 的整 minute/hour/day 倍数。
 * 复杂表达式 ("*​/15", "1,3,5") 退化为下个整点。
 * 生产用 node-cron / cron-parser；这里避免新依赖。
 */
export function computeNextCronTime(expr: string | undefined): Date {
  // very simple: 默认下个整 hour
  const now = new Date();
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(now.getUTCHours() + 1);
  if (!expr) return next;
  // 探测 "M H * * *" 形式
  const m = expr.trim().split(/\s+/);
  if (m.length === 5 && !m.slice(0, 2).join('').includes('*') && !m.slice(0, 2).join('').includes(',') && !m.slice(0, 2).join('').includes('/')) {
    const minute = Number(m[0]);
    const hour = Number(m[1]);
    const cand = new Date(now);
    cand.setUTCMinutes(minute, 0, 0);
    cand.setUTCHours(hour);
    if (cand.getTime() <= now.getTime()) cand.setUTCDate(cand.getUTCDate() + 1);
    return cand;
  }
  return next;
}
