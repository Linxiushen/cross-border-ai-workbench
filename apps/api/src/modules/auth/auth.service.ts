import { Injectable, UnauthorizedException, ConflictException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { PrismaService } from '../../common/prisma.service';
import { BillingService } from '../billing/billing.service';
import { InviteService } from '../invite/invite.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';

const SIGNUP_GIFT_CREDITS = 5000;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly billing: BillingService,
    private readonly invites: InviteService,
  ) {}

  async register(dto: RegisterDto) {
    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException('Email already registered');

    // 邀请码：预检（不消耗）
    let inviteBonus = { credits: SIGNUP_GIFT_CREDITS, plan: 'free' as string };
    if (dto.inviteCode) {
      const v = await this.invites.validate(dto.inviteCode);
      inviteBonus = { credits: v.bonusCredits ?? SIGNUP_GIFT_CREDITS, plan: (v.bonusPlan as any) ?? 'free' };
    }

    const passwordHash = await argon2.hash(dto.password);

    const result = await this.prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: {
          name: dto.tenantName || `${dto.email.split('@')[0]}'s workspace`,
          plan: inviteBonus.plan as any,
          seats: 1,
        },
      });
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email: dto.email,
          passwordHash,
          displayName: dto.displayName,
        },
      });
      await tx.membership.create({
        data: { tenantId: tenant.id, userId: user.id, role: 'owner' },
      });
      return { tenant, user };
    });

    // 兑换邀请码（原子地 +1 use）
    if (dto.inviteCode) {
      await this.invites.redeem(dto.inviteCode, result.user.id, result.tenant.id);
    }

    await this.billing.grantGift(
      result.tenant.id,
      result.user.id,
      inviteBonus.credits,
      dto.inviteCode ? `invite_redeem:${dto.inviteCode}` : 'signup_gift',
    );

    return this.issueTokens(result.user.id, result.tenant.id, result.user.email);
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !user.passwordHash) throw new UnauthorizedException('Invalid credentials');
    if (user.status !== 'active') throw new UnauthorizedException('Account disabled');

    const ok = await argon2.verify(user.passwordHash, dto.password);
    if (!ok) throw new UnauthorizedException('Invalid credentials');

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return this.issueTokens(user.id, user.tenantId, user.email);
  }

  async refresh(dto: RefreshDto) {
    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(dto.refreshToken);
    } catch (e: any) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.type !== 'refresh') throw new BadRequestException('Not a refresh token');

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'active') throw new UnauthorizedException('User disabled');

    return this.issueTokens(user.id, user.tenantId, user.email);
  }

  private async issueTokens(userId: string, tenantId: string, email: string) {
    const payload = { sub: userId, tenant_id: tenantId, email };
    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: process.env.JWT_ACCESS_TTL || '15m',
    });
    const refreshToken = await this.jwt.signAsync(
      { ...payload, type: 'refresh' },
      { expiresIn: process.env.JWT_REFRESH_TTL || '30d' },
    );
    return {
      accessToken,
      refreshToken,
      user: { id: userId, tenantId, email },
    };
  }
}
