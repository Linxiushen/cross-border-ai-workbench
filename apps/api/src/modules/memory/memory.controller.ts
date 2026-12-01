import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { MemoryConsolidatorService } from './memory-consolidator.service';
import { AdminGuard } from '../admin/admin.guard';

const CATEGORIES = ['preference', 'brand', 'market', 'product', 'template', 'fact', 'other'];

class UpsertMemoryDto {
  @IsString() key!: string;
  @IsString() value!: string;
  @IsOptional() @IsIn(CATEGORIES) category?: string;
}

@ApiTags('memory')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('memory')
export class MemoryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consolidator: MemoryConsolidatorService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query('category') category?: string) {
    return this.prisma.userMemory.findMany({
      where: { tenantId: user.tenantId, userId: user.userId, ...(category ? { category: category as any } : {}) },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
  }

  @Post()
  upsert(@CurrentUser() user: AuthUser, @Body() dto: UpsertMemoryDto) {
    return this.prisma.userMemory.upsert({
      where: { tenantId_userId_key: { tenantId: user.tenantId, userId: user.userId, key: dto.key } },
      create: {
        tenantId: user.tenantId,
        userId: user.userId,
        key: dto.key,
        value: dto.value,
        category: (dto.category ?? 'other') as any,
      },
      update: { value: dto.value, category: (dto.category ?? 'other') as any },
    });
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.prisma.userMemory.deleteMany({ where: { id, tenantId: user.tenantId, userId: user.userId } });
    return { deleted: true };
  }

  /**
   * 用户主动触发本人记忆 consolidation —— "agent，扫一下我最近的对话学点东西"
   * 限本人（tenant + user），admin 想跑全平台走另一个端点
   */
  @Post('consolidate')
  consolidate(@CurrentUser() user: AuthUser) {
    return this.consolidator.runForTenant(user.tenantId, user.userId);
  }

  /**
   * Dry-run: 只抽取候选 memory，不写库。前端拿来给用户挑选。
   */
  @Post('consolidate/preview')
  consolidatePreview(@CurrentUser() user: AuthUser) {
    return this.consolidator.dryRunForTenant(user.tenantId, user.userId);
  }

  /**
   * 智能时机：前端在对话结束后调一次问"现在该不该弹 toast？"。
   * 答 true 时前端再调 preview，避免每次 done 都跑 Haiku 浪费钱。
   */
  @Get('consolidate/should-suggest')
  async shouldSuggest(@CurrentUser() user: AuthUser) {
    return { shouldSuggest: await this.consolidator.shouldSuggestNow(user.tenantId, user.userId) };
  }

  /**
   * 用户挑选完点确认 —— 把指定 picks 写入 user_memory。
   */
  @Post('consolidate/apply')
  consolidateApply(
    @CurrentUser() user: AuthUser,
    @Body() body: { picks: Array<{ key: string; value: string; category: string; confidence: number }> },
  ) {
    return this.consolidator.applyPicked(user.tenantId, user.userId, body.picks as any);
  }

  // ───── Memory blacklist (用户拒绝的 keys 不再被自动提取) ─────

  @Get('blacklist')
  listBlacklist(@CurrentUser() user: AuthUser) {
    return this.prisma.memoryBlacklist.findMany({
      where: { tenantId: user.tenantId, userId: user.userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  @Post('blacklist')
  async addBlacklist(
    @CurrentUser() user: AuthUser,
    @Body() body: { key: string; reason?: string },
  ) {
    return this.prisma.memoryBlacklist.upsert({
      where: { tenantId_userId_key: { tenantId: user.tenantId, userId: user.userId, key: body.key } } as any,
      create: {
        tenantId: user.tenantId,
        userId: user.userId,
        key: body.key,
        reason: body.reason ?? null,
      },
      update: { reason: body.reason ?? null },
    });
  }

  @Delete('blacklist/:key')
  async removeBlacklist(@CurrentUser() user: AuthUser, @Param('key') key: string) {
    await this.prisma.memoryBlacklist.deleteMany({
      where: { tenantId: user.tenantId, userId: user.userId, key: decodeURIComponent(key) },
    });
    return { unblocked: true };
  }
}

@ApiTags('memory-admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
@Controller('admin/memory')
export class MemoryAdminController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 全平台维度：哪些 keys 被各租户最频繁拒绝？
   * 信号: extractor 一直想存这些 key 但用户都不要 → 该 key 的 system prompt 描述需要调整 / 该类别可能太宽
   */
  @Get('blacklist/noisiest')
  async noisiest(@Query('limit') limit?: string) {
    const lim = Math.min(limit ? parseInt(limit, 10) : 20, 100);
    const rows: any[] = await (this.prisma.memoryBlacklist.groupBy as any)({
      by: ['key'],
      _sum: { hitCount: true },
      _count: { _all: true },
      orderBy: { _sum: { hitCount: 'desc' } },
      take: lim,
    });
    return {
      items: rows.map((r: any) => ({
        key: r.key,
        totalHits: r._sum?.hitCount ?? 0,
        bannedByUsers: r._count?._all ?? 0,
      })),
    };
  }
}
