import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';

/**
 * 每日对账作业：
 *  1) 对每个有变动的 tenant，比较 ledger 累计余额 vs balance_after 最新值 → 应一致
 *  2) 清理过期 holds：status='held' 且 expires_at < now → 标记 expired
 *  3) 输出 ReconciliationReport
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM, { name: 'credit-reconciliation' })
  async runDaily() {
    await this.run();
  }

  /** Public — 可由管理端手动触发 */
  async run() {
    const t0 = Date.now();
    this.logger.log('Reconciliation start');

    // 1) expire stale holds
    const expired = await this.prisma.creditHold.updateMany({
      where: { status: 'held', expiresAt: { lt: new Date() } },
      data: { status: 'expired' },
    });

    // 2) ledger consistency check (per tenant)
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    const mismatches: any[] = [];
    for (const t of tenants) {
      const last = await this.prisma.creditLedgerEntry.findFirst({
        where: { tenantId: t.id },
        orderBy: { id: 'desc' },
        select: { balanceAfter: true },
      });
      const sum = await this.prisma.creditLedgerEntry.aggregate({
        where: { tenantId: t.id },
        _sum: { delta: true },
      });
      const computed = sum._sum.delta ?? 0;
      const stored = last?.balanceAfter ?? 0;
      if (computed !== stored) {
        mismatches.push({ tenantId: t.id, computed, stored, diff: computed - stored });
      }
    }

    const report = await this.prisma.reconciliationReport.create({
      data: {
        tenantsChecked: tenants.length,
        mismatchesFound: mismatches.length,
        details: { expiredHolds: expired.count, mismatches } as any,
      },
    });

    if (mismatches.length > 0) {
      this.logger.error(`Reconciliation: ${mismatches.length} mismatches found! report=${report.id}`);
    } else {
      this.logger.log(`Reconciliation OK in ${Date.now() - t0}ms (expired ${expired.count} holds, checked ${tenants.length} tenants)`);
    }
    return { reportId: report.id.toString(), mismatches: mismatches.length, expiredHolds: expired.count };
  }
}
