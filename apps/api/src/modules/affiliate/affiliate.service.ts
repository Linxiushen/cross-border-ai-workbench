import { Injectable, Logger, NotFoundException, ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

/**
 * AffiliateService — 推广员分销系统
 *
 * 流程:
 *   1. 用户在 /affiliate 申请加入推广员
 *   2. 系统生成唯一 referralCode (8 字符)
 *   3. 推广员分享链接: https://neptune.ai/?ref=XXXXX
 *   4. 访客落地：UTMTracker + 这里的 attribution 一起入库
 *   5. 访客 7 天内注册 → 关联 referredUserId
 *   6. 该用户付费 → 自动算 commission (首单 30% / 续费 10%)
 *   7. 推广员申请提现 → admin 审核 → 标记 paid
 */
@Injectable()
export class AffiliateService {
  private readonly logger = new Logger(AffiliateService.name);
  constructor(private readonly prisma: PrismaService) {}

  /** 用户申请成为推广员 */
  async enroll(userId: string, opts: { payoutEmail?: string } = {}) {
    const exists = await this.prisma.affiliate.findUnique({ where: { userId } });
    if (exists) return exists;
    return this.prisma.affiliate.create({
      data: {
        userId,
        referralCode: this.makeCode(),
        payoutEmail: opts.payoutEmail,
      },
    });
  }

  /** 公开端点：拿到落地页时调用，把 ref 关联到 visitor */
  async trackReferral(opts: { referralCode: string; visitorId: string; landingPath?: string }) {
    const aff = await this.prisma.affiliate.findUnique({ where: { referralCode: opts.referralCode } });
    if (!aff || aff.status !== 'active') return { tracked: false };

    await this.prisma.affiliateReferral.create({
      data: {
        affiliateId: aff.id,
        visitorId: opts.visitorId,
        landingPath: opts.landingPath,
      },
    });
    return { tracked: true, affiliate: { code: aff.referralCode } };
  }

  /** 注册时调用：把 visitor → user 关联到最近一次 referral */
  async attachUserToReferral(visitorId: string, userId: string) {
    const recent = await this.prisma.affiliateReferral.findFirst({
      where: { visitorId, referredUserId: null },
      orderBy: { attributedAt: 'desc' },
    });
    if (!recent) return null;
    // 检查归因窗口
    const aff = await this.prisma.affiliate.findUnique({ where: { id: recent.affiliateId } });
    if (!aff) return null;
    const windowEnd = new Date(recent.attributedAt.getTime() + aff.attributionDays * 86400_000);
    if (Date.now() > windowEnd.getTime()) return null;

    await this.prisma.affiliateReferral.update({
      where: { id: recent.id },
      data: { referredUserId: userId, convertedAt: new Date() },
    });
    this.logger.log(`[affiliate] visitor=${visitorId} → user=${userId} attributed to ${aff.referralCode}`);
    return { affiliateId: aff.id };
  }

  /** 支付成功后调用：算 commission 入账 */
  async recordCommission(opts: { paymentOrderId: string; userId: string; amountCents: number }) {
    // 找该用户是否被某个推广员推荐
    const referral = await this.prisma.affiliateReferral.findFirst({
      where: { referredUserId: opts.userId },
      orderBy: { attributedAt: 'asc' },
    });
    if (!referral) return null;

    const aff = await this.prisma.affiliate.findUnique({ where: { id: referral.affiliateId } });
    if (!aff || aff.status !== 'active') return null;

    // 是否首单
    const priorCount = await this.prisma.commission.count({
      where: { affiliateId: aff.id, paymentOrderId: { not: opts.paymentOrderId } },
    });
    const isFirst = priorCount === 0;
    const rate = isFirst ? aff.firstOrderRate : aff.recurringRate;
    const amount = Math.floor(opts.amountCents * rate);

    const commission = await this.prisma.commission.create({
      data: {
        affiliateId: aff.id,
        paymentOrderId: opts.paymentOrderId,
        amountCents: amount,
        rate,
        isFirstOrder: isFirst,
      },
    });
    await this.prisma.affiliate.update({
      where: { id: aff.id },
      data: { totalEarnedCents: { increment: amount } },
    });
    this.logger.log(`[affiliate] commission ${amount} cents → ${aff.referralCode}`);
    return commission;
  }

  /** 我作为推广员看自己 dashboard */
  async getMyDashboard(userId: string) {
    const aff = await this.prisma.affiliate.findUnique({
      where: { userId },
      include: {
        _count: { select: { referrals: true, commissions: true } },
      },
    });
    if (!aff) throw new NotFoundException('not enrolled');

    const [referrals, recentCommissions, pending] = await Promise.all([
      this.prisma.affiliateReferral.findMany({
        where: { affiliateId: aff.id },
        orderBy: { attributedAt: 'desc' },
        take: 20,
      }),
      this.prisma.commission.findMany({
        where: { affiliateId: aff.id },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.commission.aggregate({
        where: { affiliateId: aff.id, status: 'pending' },
        _sum: { amountCents: true },
        _count: true,
      }),
    ]);

    const converted = referrals.filter((r) => r.convertedAt).length;
    return {
      affiliate: aff,
      stats: {
        clicks: referrals.length,
        signups: converted,
        signupRate: referrals.length > 0 ? +(converted / referrals.length).toFixed(3) : 0,
        pendingCount: pending._count,
        pendingCents: pending._sum.amountCents ?? 0,
      },
      recentReferrals: referrals,
      recentCommissions,
      shareUrl: this.buildShareUrl(aff.referralCode),
    };
  }

  private buildShareUrl(code: string): string {
    const base = process.env.NEXT_PUBLIC_SITE_URL ?? process.env.WEB_BASE_URL ?? 'http://localhost:3000';
    return `${base}/?ref=${code}`;
  }

  private makeCode(): string {
    const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const buf = randomBytes(8);
    return Array.from(buf).map((b) => ALPHABET[b % ALPHABET.length]).join('');
  }

  // Admin
  listAll(limit = 50) {
    return this.prisma.affiliate.findMany({
      include: { _count: { select: { referrals: true, commissions: true } } },
      orderBy: { totalEarnedCents: 'desc' },
      take: limit,
    });
  }

  async approveCommissions(ids: string[]) {
    return this.prisma.commission.updateMany({
      where: { id: { in: ids }, status: 'pending' },
      data: { status: 'approved', approvedAt: new Date() },
    });
  }

  async markPaid(ids: string[]) {
    const result = await this.prisma.commission.updateMany({
      where: { id: { in: ids }, status: 'approved' },
      data: { status: 'paid', paidAt: new Date() },
    });
    // 累计支付到 affiliate.totalPaidCents
    const commissions = await this.prisma.commission.findMany({ where: { id: { in: ids } } });
    for (const c of commissions) {
      await this.prisma.affiliate.update({
        where: { id: c.affiliateId },
        data: { totalPaidCents: { increment: c.amountCents } },
      });
    }
    return result;
  }
}
