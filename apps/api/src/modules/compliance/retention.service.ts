import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';
import {
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  TENANT_RETENTION_DATA_TYPES,
  type RetentionDataType,
  type TenantRetentionDataType,
} from './retention.constants';

type RetentionPolicyRecord = {
  id: string;
  tenantId: string | null;
  dataType: string;
  retentionDays: number;
};

type TenantExecutor = (prisma: PrismaService, cutoff: Date, tenantId: string) => Promise<number>;
type SystemExecutor = (prisma: PrismaService, cutoff: Date) => Promise<number>;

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

  private readonly tenantExecutors: Record<TenantRetentionDataType, TenantExecutor> = {
    email_sends: async (p, cutoff, tenantId) => (await p.emailSend.deleteMany({ where: { tenantId, createdAt: { lt: cutoff } } })).count,
    notifications: async (p, cutoff, tenantId) => (await p.notification.deleteMany({ where: { tenantId, createdAt: { lt: cutoff }, read: true } })).count,
    workflow_runs: async (p, cutoff, tenantId) => (await p.workflowRun.deleteMany({ where: { tenantId, createdAt: { lt: cutoff } } })).count,
    ingestion_jobs: async (p, cutoff, tenantId) => (await p.ingestionJob.deleteMany({ where: { tenantId, createdAt: { lt: cutoff }, status: { in: ['done', 'failed'] } } })).count,
  };

  // These unscoped executors are reachable only from the trusted scheduled runner.
  private readonly systemExecutors: Record<RetentionDataType, SystemExecutor> = {
    access_logs: async (p, cutoff) => (await p.accessAuditLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    model_usage: async (p, cutoff) => (await p.modelUsage.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    alert_logs: async (p, cutoff) => (await p.alertLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    email_sends: async (p, cutoff) => (await p.emailSend.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    notifications: async (p, cutoff) => (await p.notification.deleteMany({ where: { createdAt: { lt: cutoff }, read: true } })).count,
    workflow_runs: async (p, cutoff) => (await p.workflowRun.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
    ingestion_jobs: async (p, cutoff) => (await p.ingestionJob.deleteMany({ where: { createdAt: { lt: cutoff }, status: { in: ['done', 'failed'] } } })).count,
    tool_cache: async (p, cutoff) => (await p.toolCache.deleteMany({ where: { createdAt: { lt: cutoff } } })).count,
  };

  constructor(private readonly prisma: PrismaService) {}

  supportedDataTypes(): string[] {
    return [...TENANT_RETENTION_DATA_TYPES];
  }

  async upsertPolicy(input: { tenantId: string; dataType: string; retentionDays: number; enabled?: boolean }) {
    if (!input.tenantId) throw new BadRequestException('tenantId is required');
    if (!this.tenantExecutors[input.dataType as TenantRetentionDataType]) {
      throw new BadRequestException(`dataType is not available for tenant retention: ${input.dataType}`);
    }
    this.assertRetentionDays(input.retentionDays);
    return this.prisma.retentionPolicy.upsert({
      where: { tenantId_dataType: { tenantId: input.tenantId, dataType: input.dataType } as any },
      create: { tenantId: input.tenantId, dataType: input.dataType, retentionDays: input.retentionDays, enabled: input.enabled ?? true },
      update: { retentionDays: input.retentionDays, enabled: input.enabled },
    });
  }

  list(tenantId: string) {
    return this.prisma.retentionPolicy.findMany({
      where: { tenantId },
      orderBy: { dataType: 'asc' },
    });
  }

  /** Tenant-facing execution path: ownership and tenant filtering are mandatory. */
  async runPolicy(tenantId: string, policyId: string): Promise<{ dataType: string; deleted: number }> {
    const policy = await this.prisma.retentionPolicy.findFirst({ where: { id: policyId, tenantId } });
    if (!policy) throw new NotFoundException('retention policy not found');
    return this.executeTenantPolicy(policy as RetentionPolicyRecord & { tenantId: string });
  }

  private async executeTenantPolicy(policy: RetentionPolicyRecord & { tenantId: string }): Promise<{ dataType: string; deleted: number }> {
    const exec = this.tenantExecutors[policy.dataType as TenantRetentionDataType];
    if (!exec) {
      throw new BadRequestException(`dataType is not available for tenant retention: ${policy.dataType}`);
    }
    this.assertRetentionDays(policy.retentionDays);
    const cutoff = this.cutoffFor(policy.retentionDays);
    const deleted = await exec(this.prisma, cutoff, policy.tenantId);
    await this.recordRun(policy.id, deleted);
    this.logDeletion(policy.dataType, policy.retentionDays, deleted);
    return { dataType: policy.dataType, deleted };
  }

  /** System-wide cleanup is intentionally callable only by the scheduled runner below. */
  private async runSystemPolicy(policy: RetentionPolicyRecord & { tenantId: null }): Promise<{ dataType: string; deleted: number }> {
    const exec = this.systemExecutors[policy.dataType as RetentionDataType];
    if (!exec) throw new BadRequestException(`no system retention executor for ${policy.dataType}`);
    this.assertRetentionDays(policy.retentionDays);
    const deleted = await exec(this.prisma, this.cutoffFor(policy.retentionDays));
    await this.recordRun(policy.id, deleted);
    this.logDeletion(policy.dataType, policy.retentionDays, deleted);
    return { dataType: policy.dataType, deleted };
  }

  private async recordRun(policyId: string, deleted: number): Promise<void> {
    await this.prisma.retentionPolicy.update({
      where: { id: policyId },
      data: { lastRunAt: new Date(), lastDeletedCount: deleted },
    });
  }

  /** 每天凌晨 3:30 UTC 跑所有 enabled policy */
  @Cron('30 3 * * *', { name: 'data_retention', timeZone: 'UTC' })
  async runAll(): Promise<{ ran: number; totalDeleted: number }> {
    const policies = await this.prisma.retentionPolicy.findMany({ where: { enabled: true } });
    let totalDeleted = 0;
    for (const p of policies) {
      try {
        const r = p.tenantId === null
          ? await this.runSystemPolicy(p as RetentionPolicyRecord & { tenantId: null })
          : await this.executeTenantPolicy(p as RetentionPolicyRecord & { tenantId: string });
        totalDeleted += r.deleted;
      } catch (e: any) {
        this.logger.error(`retention policy ${p.dataType} failed: ${e.message}`);
      }
    }
    return { ran: policies.length, totalDeleted };
  }

  private assertRetentionDays(retentionDays: number): void {
    if (!Number.isInteger(retentionDays) || retentionDays < MIN_RETENTION_DAYS || retentionDays > MAX_RETENTION_DAYS) {
      throw new BadRequestException(`retentionDays must be an integer between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS}`);
    }
  }

  private cutoffFor(retentionDays: number): Date {
    return new Date(Date.now() - retentionDays * 86400_000);
  }

  private logDeletion(dataType: string, retentionDays: number, deleted: number): void {
    if (deleted > 0) this.logger.log(`retention ${dataType}: deleted ${deleted} rows older than ${retentionDays}d`);
  }
}
