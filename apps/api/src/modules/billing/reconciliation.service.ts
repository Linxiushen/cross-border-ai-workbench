import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../common/prisma.service';
import { expireSafeCreditHolds } from './hold-expiry';

/**
 * 每日对账作业：
 *  1) 对每个有变动的 tenant，比较 ledger 累计余额 vs balance_after 最新值 → 应一致
 *  2) 释放安全过期 holds；供应商状态未知或已交付待结算的预占持续保留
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
    const expiredHolds = await expireSafeCreditHolds(this.prisma);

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
        details: { expiredHolds, mismatches } as any,
      },
    });

    if (mismatches.length > 0) {
      this.logger.error(`Reconciliation: ${mismatches.length} mismatches found! report=${report.id}`);
    } else {
      this.logger.log(`Reconciliation OK in ${Date.now() - t0}ms (expired ${expiredHolds} holds, checked ${tenants.length} tenants)`);
    }
    return { reportId: report.id.toString(), mismatches: mismatches.length, expiredHolds };
  }
}
