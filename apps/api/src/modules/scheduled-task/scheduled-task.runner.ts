import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { NotificationService } from '../notification/notification.service';
import { nextCronTimeUTC } from '../workflow-engine/triggers/cron-parser.util';

/**
 * ScheduledTaskRunner —— 每分钟扫一次到期的 ScheduledJob，把 job.prompt 当成一次新对话跑 Agent，
 * 结果落进一条新会话(用户可在历史里看到)。完成 ScheduledJob 这个一直没人跑的"孤儿表"。
 *
 * 防重复：先把 nextRunAt 滚到下一次再异步执行(同一分钟不会被重复取到)。单 Node 足够。
 */
@Injectable()
export class ScheduledTaskRunner {
  private readonly logger = new Logger(ScheduledTaskRunner.name);
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
    private readonly notifications: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'scheduled_task_runner' })
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date();
      const due = await this.prisma.scheduledJob.findMany({
        where: { enabled: true, nextRunAt: { lte: now, not: null } },
        take: 20,
        orderBy: { nextRunAt: 'asc' },
      });
      for (const job of due) {
        // 先滚动 nextRunAt + 记 lastRunAt，避免被下一个 tick 重复取到
        const next = nextCronTimeUTC(job.cronExpr, now);
        await this.prisma.scheduledJob.update({ where: { id: job.id }, data: { lastRunAt: now, nextRunAt: next } }).catch(() => undefined);
        // 异步执行，不阻塞扫描
        this.runJob(job).catch((e) => this.logger.error(`scheduled job ${job.id} failed: ${e?.message ?? e}`));
      }
    } catch (e: any) {
      this.logger.error(`scheduler tick error: ${e?.message ?? e}`);
    } finally {
      this.busy = false;
    }
  }

  private async runJob(job: { id: string; tenantId: string; userId: string; name: string; prompt: string }): Promise<void> {
    const conv = await this.prisma.conversation.create({
      data: { tenantId: job.tenantId, userId: job.userId, title: `[定时] ${job.name}` },
    });
    let answer = '';
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      // 安全兜底：单次定时任务最多跑 4 分钟
      const guard = setTimeout(done, 4 * 60 * 1000);
      this.agent
        .converse({ conversationId: conv.id, tenantId: job.tenantId, userId: job.userId, userText: job.prompt })
        .subscribe({
          next: (e: any) => { if (e?.type === 'text_delta' && typeof e.delta === 'string') answer += e.delta; },
          complete: () => { clearTimeout(guard); done(); },
          error: (e) => { this.logger.warn(`scheduled job ${job.id} converse error: ${e?.message ?? e}`); clearTimeout(guard); done(); },
        });
    });
    // 主动推送：结果摘要 → 站内通知(SSE 实时)，并附跳转到该会话
    const summary = answer.replace(/\[[^\]]{0,40}…\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 280);
    await this.notifications
      .push({
        tenantId: job.tenantId,
        userId: job.userId,
        kind: 'info' as any,
        title: `定时任务「${job.name}」已执行`,
        body: summary || '已完成，点击查看结果。',
        actionUrl: `/chat?c=${conv.id}`,
      })
      .catch((e) => this.logger.warn(`scheduled job ${job.id} notify failed: ${e?.message ?? e}`));
    this.logger.log(`scheduled job "${job.name}" (${job.id}) ran → conversation ${conv.id}`);
  }
}
