import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async systemKpi() {
    const [tenants, users, conversations, jobsToday, paidLifetime, ledgerLifetime] = await Promise.all([
      this.prisma.tenant.count(),
      this.prisma.user.count({ where: { status: 'active' } }),
      this.prisma.conversation.count(),
      this.prisma.imageJob.count({
        where: { queuedAt: { gte: new Date(Date.now() - 86_400_000) } },
      }),
      this.prisma.paymentOrder.aggregate({
        where: { status: 'paid' },
        _sum: { amountCents: true },
        _count: true,
      }),
      this.prisma.creditLedgerEntry.aggregate({
        where: { delta: { lt: 0 } },
        _sum: { delta: true },
      }),
    ]);
    return {
      tenants,
      activeUsers: users,
      conversations,
      jobsLast24h: jobsToday,
      lifetimeRevenueUsd: (paidLifetime._sum.amountCents ?? 0) / 100,
      lifetimePaidOrders: paidLifetime._count,
      lifetimeCreditsConsumed: Math.abs(ledgerLifetime._sum.delta ?? 0),
    };
  }

  async listTenants(opts: { search?: string; limit?: number } = {}) {
    return this.prisma.tenant.findMany({
      where: opts.search
        ? { name: { contains: opts.search, mode: 'insensitive' } }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: opts.limit ?? 50,
      include: {
        _count: { select: { users: true, imageJobs: true, conversations: true, subscriptions: true } },
      },
    });
  }

  async getTenant(id: string) {
    const t = await this.prisma.tenant.findUnique({
      where: { id },
      include: {
        users: { select: { id: true, email: true, status: true, lastLoginAt: true, createdAt: true } },
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 5 },
        _count: { select: { imageJobs: true, conversations: true, sellerAccounts: true } },
      },
    });
    if (!t) throw new NotFoundException();

    const lastBal = await this.prisma.creditLedgerEntry.findFirst({
      where: { tenantId: id },
      orderBy: { id: 'desc' },
      select: { balanceAfter: true },
    });
    const quotaOverride = await this.prisma.tenantQuota.findUnique({ where: { tenantId: id } });

    return { ...t, balance: lastBal?.balanceAfter ?? 0, quotaOverride };
  }

  async setTenantPlan(id: string, plan: string) {
    return this.prisma.tenant.update({ where: { id }, data: { plan: plan as any } });
  }

  async setQuotaOverride(tenantId: string, dailyCap: number, monthlyCap: number, notes?: string) {
    return this.prisma.tenantQuota.upsert({
      where: { tenantId },
      create: { tenantId, dailyCreditCap: dailyCap, monthlyCreditCap: monthlyCap, notes },
      update: { dailyCreditCap: dailyCap, monthlyCreditCap: monthlyCap, notes },
    });
  }

  async forceDisableUser(userId: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { status: 'disabled' },
    });
  }

  async grantCredits(tenantId: string, amount: number, reason: string) {
    if (amount === 0) throw new BadRequestException('amount cannot be zero');
    const last = await this.prisma.creditLedgerEntry.findFirst({
      where: { tenantId },
      orderBy: { id: 'desc' },
      select: { balanceAfter: true },
    });
    return this.prisma.creditLedgerEntry.create({
      data: {
        tenantId,
        delta: amount,
        balanceAfter: (last?.balanceAfter ?? 0) + amount,
        reason: amount > 0 ? 'gift' : 'adjustment',
        refType: 'admin_grant',
        metadata: { adminReason: reason } as any,
      },
    });
  }

  async recentSignups(limit = 20) {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, email: true, tenantId: true, status: true, createdAt: true, lastLoginAt: true },
    });
  }

  async recentErrors(limit = 20) {
    return this.prisma.auditLog.findMany({
      where: { status: { gte: 500 } },
      orderBy: { id: 'desc' },
      take: limit,
    });
  }
}
