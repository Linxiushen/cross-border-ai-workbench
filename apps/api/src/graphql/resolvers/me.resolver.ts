import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { GqlAuthGuard } from '../gql-auth.guard';
import { GqlCurrentUser } from '../current-user.decorator';
import type { AuthUser } from '../../common/current-user.decorator';
import {
  UserGql, TenantGql, ConversationGql, BalanceGql, QuotaStatusGql,
  KpiSummaryGql, FeatureCountGql, MemoryItemGql,
} from '../types/common.types';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../../modules/billing/billing.service';
import { AnalyticsService } from '../../modules/analytics/analytics.service';

@UseGuards(GqlAuthGuard)
@Resolver()
export class MeResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly analytics: AnalyticsService,
  ) {}

  @Query(() => UserGql)
  async me(@GqlCurrentUser() ctx: AuthUser): Promise<UserGql> {
    const u = await this.prisma.user.findUnique({ where: { id: ctx.userId } });
    if (!u) throw new Error('user not found');
    return {
      id: u.id,
      email: u.email,
      displayName: u.displayName ?? undefined,
      tenantId: u.tenantId,
      locale: u.locale,
      createdAt: u.createdAt,
    };
  }

  @Query(() => TenantGql)
  async tenant(@GqlCurrentUser() ctx: AuthUser): Promise<TenantGql> {
    const t = await this.prisma.tenant.findUnique({ where: { id: ctx.tenantId } });
    if (!t) throw new Error('tenant not found');
    return { id: t.id, name: t.name, plan: t.plan, seats: t.seats, createdAt: t.createdAt };
  }

  @Query(() => [ConversationGql])
  async conversations(
    @GqlCurrentUser() ctx: AuthUser,
    @Args('limit', { type: () => Int, defaultValue: 20 }) limit: number,
  ): Promise<ConversationGql[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { tenantId: ctx.tenantId, userId: ctx.userId, archived: false },
      orderBy: [{ pinned: 'desc' }, { lastMessageAt: 'desc' }],
      take: limit,
    });
    return rows.map((c) => ({
      id: c.id,
      title: c.title ?? undefined,
      pinned: c.pinned,
      lastMessageAt: c.lastMessageAt ?? undefined,
      createdAt: c.createdAt,
    }));
  }

  @Query(() => BalanceGql)
  async balance(@GqlCurrentUser() ctx: AuthUser): Promise<BalanceGql> {
    return { credits: await this.billing.getBalance(ctx.tenantId) };
  }

  @Query(() => QuotaStatusGql)
  quota(@GqlCurrentUser() ctx: AuthUser) {
    return this.billing.getQuotaStatus(ctx.tenantId);
  }

  @Query(() => KpiSummaryGql)
  kpi(@GqlCurrentUser() ctx: AuthUser) {
    return this.analytics.kpiSummary(ctx.tenantId);
  }

  @Query(() => [FeatureCountGql])
  featureBreakdown(
    @GqlCurrentUser() ctx: AuthUser,
    @Args('days', { type: () => Int, defaultValue: 30 }) days: number,
  ) {
    return this.analytics.featureBreakdown(ctx.tenantId, days);
  }

  @Query(() => [MemoryItemGql])
  async memories(
    @GqlCurrentUser() ctx: AuthUser,
    @Args('category', { nullable: true }) category?: string,
  ): Promise<MemoryItemGql[]> {
    const rows = await this.prisma.userMemory.findMany({
      where: { tenantId: ctx.tenantId, userId: ctx.userId, ...(category ? { category: category as any } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    return rows.map((r) => ({
      id: r.id, key: r.key, value: r.value, category: r.category, updatedAt: r.updatedAt,
    }));
  }
}
