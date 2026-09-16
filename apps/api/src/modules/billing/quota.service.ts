import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';

const PLAN_DAILY_CAP: Record<string, number> = {
  free: 500,
  basic: 5_000,
  pro: 25_000,
  team_std: 50_000,
  team_high: 120_000,
  team_flag: 300_000,
  enterprise: 1_000_000,
};
const PLAN_MONTHLY_CAP: Record<string, number> = {
  free: 5_000,
  basic: 42_000,
  pro: 252_000,
  team_std: 432_000,
  team_high: 864_000,
  team_flag: 1_728_000,
  enterprise: 10_000_000,
};

@Injectable()
export class QuotaService {
  private readonly logger = new Logger(QuotaService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 在创建 hold 前调用：检查剩余额度，抛 BadRequestException 即拒绝。 */
  async assertWithinDailyCap(tenantId: string, addAmount: number) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new BadRequestException('tenant not found');

    const override = await this.prisma.tenantQuota.findUnique({ where: { tenantId } });
    const dailyCap = override?.dailyCreditCap ?? PLAN_DAILY_CAP[tenant.plan] ?? 500;
    const today = this.todayStart();

    const usage = await this.prisma.creditUsageDaily.findUnique({
      where: { tenantId_day: { tenantId, day: today } },
    });
    const spent = usage?.totalSpent ?? 0;

    if (spent + addAmount > dailyCap) {
      throw new BadRequestException(
        `Daily quota exceeded: spent=${spent}, request=${addAmount}, cap=${dailyCap} (plan=${tenant.plan}). Upgrade or wait until tomorrow.`,
      );
    }
  }

  /** 在 commitHold 成功后调用：累加日消耗计数。 */
  async accumulate(tx: Prisma.TransactionClient | PrismaService, tenantId: string, amount: number) {
    const today = this.todayStart();
    await (tx as any).creditUsageDaily.upsert({
      where: { tenantId_day: { tenantId, day: today } },
      create: { tenantId, day: today, totalSpent: amount },
      update: { totalSpent: { increment: amount } },
    });
  }

  async getStatus(tenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    const override = await this.prisma.tenantQuota.findUnique({ where: { tenantId } });
    const dailyCap = override?.dailyCreditCap ?? PLAN_DAILY_CAP[tenant?.plan ?? 'free'] ?? 500;
    const monthlyCap = override?.monthlyCreditCap ?? PLAN_MONTHLY_CAP[tenant?.plan ?? 'free'] ?? 5_000;

    const today = this.todayStart();
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    const [dailyRow, monthAgg] = await Promise.all([
      this.prisma.creditUsageDaily.findUnique({ where: { tenantId_day: { tenantId, day: today } } }),
      this.prisma.creditUsageDaily.aggregate({
        _sum: { totalSpent: true },
        where: { tenantId, day: { gte: monthStart } },
      }),
    ]);

    const dailySpent = dailyRow?.totalSpent ?? 0;
    const monthlySpent = monthAgg._sum.totalSpent ?? 0;
    return {
      plan: tenant?.plan,
      daily: { spent: dailySpent, cap: dailyCap, remaining: Math.max(0, dailyCap - dailySpent) },
      monthly: { spent: monthlySpent, cap: monthlyCap, remaining: Math.max(0, monthlyCap - monthlySpent) },
    };
  }

  private todayStart(): Date {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }
}
