import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../common/prisma.service';

@Injectable()
export class InviteService {
  private readonly logger = new Logger(InviteService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Admin / 内部用：批量生成邀请码 */
  async generate(opts: {
    count: number;
    bonusCredits?: number;
    bonusPlan?: string;
    maxUses?: number;
    expiresAt?: Date;
    note?: string;
    createdBy?: string;
  }) {
    const codes = Array.from({ length: opts.count }).map(() => this.randomCode());
    await this.prisma.inviteCode.createMany({
      data: codes.map((code) => ({
        code,
        createdBy: opts.createdBy ?? null,
        bonusCredits: opts.bonusCredits ?? 5000,
        bonusPlan: (opts.bonusPlan as any) ?? null,
        maxUses: opts.maxUses ?? 1,
        expiresAt: opts.expiresAt ?? null,
        note: opts.note ?? null,
      })),
    });
    return { count: codes.length, codes };
  }

  /** 用户注册前预检：邀请码是否有效 */
  async validate(code: string) {
    // 缺 code 时直接 400(否则 findUnique({where:{code: undefined}}) 会 Prisma 报错 → 500)
    if (!code) throw new BadRequestException('缺少邀请码参数 (code)');
    const c = await this.prisma.inviteCode.findUnique({ where: { code } });
    if (!c) throw new BadRequestException('Invalid invite code');
    if (c.status !== 'active') throw new BadRequestException(`Code ${c.status}`);
    if (c.expiresAt && c.expiresAt < new Date()) {
      await this.prisma.inviteCode.update({ where: { id: c.id }, data: { status: 'expired' } });
      throw new BadRequestException('Code expired');
    }
    if (c.uses >= c.maxUses) {
      await this.prisma.inviteCode.update({ where: { id: c.id }, data: { status: 'exhausted' } });
      throw new BadRequestException('Code exhausted');
    }
    return {
      valid: true,
      bonusCredits: c.bonusCredits,
      bonusPlan: c.bonusPlan,
      remainingUses: c.maxUses - c.uses,
    };
  }

  /** 注册时调用：原子地增加 uses，写 redemption 记录 */
  async redeem(code: string, userId: string, tenantId: string) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.inviteCode.findUnique({ where: { code } });
      if (!c || c.status !== 'active') throw new BadRequestException('invalid code');
      if (c.uses >= c.maxUses) throw new BadRequestException('exhausted');
      if (c.expiresAt && c.expiresAt < new Date()) throw new BadRequestException('expired');

      const updated = await tx.inviteCode.update({
        where: { id: c.id, uses: c.uses }, // optimistic
        data: {
          uses: { increment: 1 },
          status: c.uses + 1 >= c.maxUses ? 'exhausted' : 'active',
        },
      });
      await tx.inviteRedemption.create({
        data: { inviteCodeId: c.id, userId, tenantId },
      });
      return { bonusCredits: updated.bonusCredits, bonusPlan: updated.bonusPlan };
    });
  }

  /** Admin: 列表 */
  list(opts: { active?: boolean; limit?: number } = {}) {
    return this.prisma.inviteCode.findMany({
      where: opts.active ? { status: 'active' } : undefined,
      orderBy: { createdAt: 'desc' },
      take: opts.limit ?? 100,
      include: { _count: { select: { redemptions: true } } },
    });
  }

  /** Admin: 撤销 */
  async revoke(id: string) {
    return this.prisma.inviteCode.update({ where: { id }, data: { status: 'revoked' } });
  }

  /** 8 字符 base32（去除易混淆字符 0/O/1/I/L） */
  private randomCode(): string {
    const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const buf = randomBytes(8);
    return Array.from(buf).map((b) => ALPHABET[b % ALPHABET.length]).join('');
  }
}
