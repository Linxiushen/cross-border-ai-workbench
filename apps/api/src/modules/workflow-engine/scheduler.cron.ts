import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';
import { WorkflowExecutorService } from './executor.service';
import { computeNextCronTime } from './workflow.service';

/**
 * WorkflowScheduler —— 每分钟扫一次到期的 cron triggers，把对应 workflow run 起跑.
 *
 * 设计:
 *   - 一次拉所有 next_fire_at <= now 且 enabled=true 的 trigger（最多 200 条）
 *   - 对每个 trigger 触发 executor.runWorkflow + 立刻更新 lastFireAt / nextFireAt
 *   - 执行本身异步：scheduler 只负责"投递"，run 在后台跑
 *   - 同一 trigger 同一时间不会被两个 scheduler 抢（updateMany 的 next_fire_at 检查 + nextFireAt 的滚动）
 *
 * 生产建议: 多实例部署时用 db row-level lock (FOR UPDATE SKIP LOCKED) 防 dup；
 * 当前单 Node 跑没问题。
 */
@Injectable()
export class WorkflowScheduler {
  private readonly logger = new Logger(WorkflowScheduler.name);
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: WorkflowExecutorService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'workflow_scheduler' })
  async tick() {
    if (this.busy) {
      this.logger.warn('scheduler tick skipped: previous tick still running');
      return;
    }
    this.busy = true;
    try {
      await this.fireDueTriggers();
    } catch (e: any) {
      this.logger.error(`scheduler error: ${e.message}`);
    } finally {
      this.busy = false;
    }
  }

  private async fireDueTriggers() {
    const now = new Date();
    const dueTriggers = await this.prisma.workflowTrigger.findMany({
      where: {
        enabled: true,
        kind: 'cron',
        nextFireAt: { lte: now, not: null },
      },
      include: { workflow: true },
      take: 200,
      orderBy: { nextFireAt: 'asc' },
    });

    for (const trig of dueTriggers) {
      if (!trig.workflow || trig.workflow.status !== 'active') continue;
      try {
        // 加 advisory lock: 先把 nextFireAt 推到下一次，再触发；若 update 影响 0 行说明被别的 worker 抢了
        const newNext = computeNextCronTime((trig.config as any)?.expression);
        const claimed = await this.prisma.workflowTrigger.updateMany({
          where: { id: trig.id, nextFireAt: trig.nextFireAt },
          data: { lastFireAt: now, nextFireAt: newNext },
        });
        if (claimed.count === 0) continue; // 别人抢到了

        const version = await this.prisma.workflowVersion.findUnique({
          where: { workflowId_version: { workflowId: trig.workflowId, version: trig.workflow.activeVersion } as any },
        });
        if (!version) continue;

        // 异步 fire-and-forget；不阻塞 scheduler
        this.executor
          .runWorkflow({
            workflowId: trig.workflowId,
            versionId: version.id,
            tenantId: trig.workflow.tenantId,
            triggeredBy: 'cron',
            inputs: (trig.config as any)?.inputs ?? {},
            definition: version.definition as any,
          })
          .catch((e) => this.logger.warn(`scheduled run failed wf=${trig.workflowId}: ${e.message}`));
      } catch (e: any) {
        this.logger.warn(`failed to fire trigger ${trig.id}: ${e.message}`);
      }
    }
  }
}
