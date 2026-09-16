import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';

/**
 * 数据保留策略引擎 —— 按 RetentionPolicy 配置定期清理过期数据.
 *
 * 每个 dataType 映射到一张表 + 时间字段；cron 每天扫所有 enabled policy 执行 deleteMany。
 * 平台默认策略（tenantId=null）兜底；tenant 可覆盖。
 *
 * 合规价值: GDPR "存储限制原则" —— 个人数据不能无限期保留。
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  // dataType → 删除执行器（cutoff = 截止时间）
  private readonly executors: Record<string, (prisma: PrismaService, cutoff: Date, tenantId: string | null) => Promise<number>> = {
    access_logs: async (p, cutoff) => (await p.accessAuditLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    model_usage: async (p, cutoff) => (await p.modelUsage.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    alert_logs: async (p, cutoff) => (await p.alertLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    email_sends: async (p, cutoff, t) => (await p.emailSend.deleteMany({ where: { createdAt: { lt: cutoff }, ...(t ? { tenantId: t } : {}) } })).count,
    notifications: async (p, cutoff, t) => (await p.notification.deleteMany({ where: { createdAt: { lt: cutoff }, read: true, ...(t ? { tenantId: t } : {}) } })).count,
    workflow_runs: async (p, cutoff, t) => (await p.workflowRun.deleteMany({ where: { createdAt: { lt: cutoff }, ...(t ? { tenantId: t } : {}) } })).count,
    ingestion_jobs: async (p, cutoff, t) => (await p.ingestionJob.deleteMany({ where: { createdAt: { lt: cutoff }, status: { in: ['done', 'failed'] }, ...(t ? { tenantId: t } : {}) } })).count,
    tool_cache: async (p, cutoff) => (await p.toolCache.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
  };

  constructor(private readonly prisma: PrismaService) {}

  supportedDataTypes(): string[] {
    return Object.keys(this.executors);
  }

  async upsertPolicy(input: { tenantId?: string | null; dataType: string; retentionDays: number; enabled?: boolean }) {
    if (!this.executors[input.dataType]) {
      throw new Error(`unknown dataType: ${input.dataType}`);
    }
    return this.prisma.retentionPolicy.upsert({
      where: { tenantId_dataType: { tenantId: input.tenantId ?? null, dataType: input.dataType } as any },
      create: { tenantId: input.tenantId ?? null, dataType: input.dataType, retentionDays: input.retentionDays, enabled: input.enabled ?? true },
      update: { retentionDays: input.retentionDays, enabled: input.enabled },
    });
  }

  list(tenantId?: string | null) {
    return this.prisma.retentionPolicy.findMany({
      where: tenantId === undefined ? {} : { OR: [{ tenantId }, { tenantId: null }] },
      orderBy: { dataType: 'asc' },
    });
  }

  /** 执行单条 policy */
  async runPolicy(policyId: string): Promise<{ dataType: string; deleted: number }> {
    const policy = await this.prisma.retentionPolicy.findUnique({ where: { id: policyId } });
    if (!policy) throw new Error('policy not found');
    const exec = this.executors[policy.dataType];
    if (!exec) throw new Error(`no executor for ${policy.dataType}`);
    const cutoff = new Date(Date.now() - policy.retentionDays * 86400_000);
    const deleted = await exec(this.prisma, cutoff, policy.tenantId);
    await this.prisma.retentionPolicy.update({
      where: { id: policyId },
      data: { lastRunAt: new Date(), lastDeletedCount: deleted },
    });
    if (deleted > 0) this.logger.log(`retention ${policy.dataType}: deleted ${deleted} rows older than ${policy.retentionDays}d`);
    return { dataType: policy.dataType, deleted };
  }

  /** 每天凌晨 3:30 UTC 跑所有 enabled policy */
  @Cron('30 3 * * *', { name: 'data_retention', timeZone: 'UTC' })
  async runAll(): Promise<{ ran: number; totalDeleted: number }> {
    const policies = await this.prisma.retentionPolicy.findMany({ where: { enabled: true } });
    let totalDeleted = 0;
    for (const p of policies) {
      try {
        const r = await this.runPolicy(p.id);
        totalDeleted += r.deleted;
      } catch (e: any) {
        this.logger.error(`retention policy ${p.dataType} failed: ${e.message}`);
      }
    }
    return { ran: policies.length, totalDeleted };
  }
}
