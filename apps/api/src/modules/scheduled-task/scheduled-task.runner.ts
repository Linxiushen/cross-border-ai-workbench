import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Subscription } from 'rxjs';
import { PrismaService } from '../../common/prisma.service';
import { AgentService } from '../agent/agent.service';
import { NotificationService } from '../notification/notification.service';
import { nextCronTimeUTC } from '../workflow-engine/triggers/cron-parser.util';

/**
 * ScheduledTaskRunner —— 每分钟扫一次到期的 ScheduledJob，把 job.prompt 当成一次新对话跑 Agent，
 * 结果落进一条新会话(用户可在历史里看到)。完成 ScheduledJob 这个一直没人跑的"孤儿表"。
 *
 * 以 nextRunAt 的原值做数据库条件领取，同一到期轮次仅一个实例能启动。
 * 每进程最多四个任务；过期工作保留在数据库等待后续扫描。
 */
@Injectable()
export class ScheduledTaskRunner implements OnModuleDestroy {
  private readonly logger = new Logger(ScheduledTaskRunner.name);
  private busy = false;
  private shutdown = false;
  private readonly running = new Set<Promise<void>>();
  private readonly cancelActive = new Set<() => void>();
  private tickPending?: Promise<void>;
  private drainPending?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentService,
    private readonly notifications: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'scheduled_task_runner' })
  async tick() {
    if (this.busy || this.shutdown || this.running.size >= 4) return;
    const work = this.scanDue();
    this.tickPending = work;
    try { await work; }
    finally { if (this.tickPending === work) this.tickPending = undefined; }
  }

  private async scanDue() {
    this.busy = true;
    try {
      const now = new Date();
      const due = await this.prisma.scheduledJob.findMany({
        where: { enabled: true, nextRunAt: { lte: now, not: null } },
        take: 20,
        orderBy: { nextRunAt: 'asc' },
      });
      for (const job of due) {
        if (this.shutdown || this.running.size >= 4) break;
        try {
          const next = nextCronTimeUTC(job.cronExpr, now);
          const claimed = await this.prisma.scheduledJob.updateMany({
            where: {
              id: job.id, enabled: true, nextRunAt: job.nextRunAt,
              cronExpr: job.cronExpr, prompt: job.prompt, name: job.name,
            },
            data: { lastRunAt: now, nextRunAt: next },
          });
          if (claimed.count !== 1 || this.shutdown) continue;
          const work = this.runJob(job)
            .catch(() => this.logger.error(`scheduled job ${job.id} execution failed`))
            .finally(() => this.running.delete(work));
          this.running.add(work);
        } catch {
          // A bad cron or failed claim must not launch work or prevent other jobs.
          this.logger.warn(`scheduled job ${job.id} could not be claimed`);
        }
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
    if (this.shutdown) return;
    let answer = '';
    const outcome = await new Promise<'succeeded' | 'failed' | 'timeout' | 'canceled'>((resolve) => {
      let outcome: 'succeeded' | 'failed' | 'timeout' | 'canceled' = 'succeeded';
      let settled = false;
      // The aggregate also handles synchronously completing observables: adding
      // their subscription after done() immediately tears it down.
      const subscription = new Subscription();
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        this.cancelActive.delete(cancel);
        subscription.unsubscribe();
        resolve(outcome);
      };
      const cancel = () => { outcome = 'canceled'; done(); };
      const guard = setTimeout(() => { outcome = 'timeout'; done(); }, 4 * 60 * 1000);
      this.cancelActive.add(cancel);
      try {
        subscription.add(this.agent
          .converse({ conversationId: conv.id, tenantId: job.tenantId, userId: job.userId, userText: job.prompt })
          .subscribe({
            next: (e) => {
              if (settled) return;
              if (e.type === 'message_revise') answer = '';
              if (e.type === 'text_delta') answer = (answer + e.delta).slice(0, 2_000);
              if (e.type === 'message_complete' && ['error', 'rejected', 'max_steps'].includes(e.stopReason)) outcome = 'failed';
              if (e.type === 'done') done();
            },
            complete: done,
            error: () => { outcome = 'failed'; done(); },
          }));
      } catch { outcome = 'failed'; done(); }
    });
    if (this.shutdown || outcome === 'canceled') return;
    // 主动推送：结果摘要 → 站内通知(SSE 实时)，并附跳转到该会话
    const summary = answer.replace(/\[[^\]]{0,40}…\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 280);
    await this.notifications
      .push({
        tenantId: job.tenantId,
        userId: job.userId,
        kind: outcome === 'timeout' ? 'warning' : outcome === 'failed' ? 'error' : 'info',
        title: `定时任务「${job.name}」${outcome === 'timeout' ? '已超时' : outcome === 'failed' ? '执行失败' : '已完成'}`,
        body: outcome === 'timeout' ? '已停止本次执行，已产生的部分内容可在会话中查看。'
          : outcome === 'failed' ? '本次执行未成功完成，请打开会话检查模型或工具配置。'
            : summary || '已完成，点击查看结果。',
        actionUrl: `/chat?c=${conv.id}`,
      })
      .catch((e) => this.logger.warn(`scheduled job ${job.id} notify failed: ${e?.message ?? e}`));
    this.logger.log(`scheduled job ${job.id} ${outcome} → conversation ${conv.id}`);
  }

  stopAndDrain(): Promise<void> {
    if (this.drainPending) return this.drainPending;
    this.shutdown = true;
    for (const cancel of [...this.cancelActive]) cancel();
    this.drainPending = (async () => {
      await this.tickPending;
      await Promise.allSettled([...this.running]);
    })();
    return this.drainPending;
  }

  onModuleDestroy() { return this.stopAndDrain(); }
}
