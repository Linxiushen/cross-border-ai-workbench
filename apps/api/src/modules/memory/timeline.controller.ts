import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * Memory Timeline — 给用户一种「时间感」地浏览 agent 替自己学过的所有事。
 *
 *   Memory 控制器（memory.controller.ts）已经覆盖了 CRUD / consolidate / blacklist；
 *   本文件只补两个用户体验向的端点：
 *
 *     - GET  /memory/timeline?days=N   按天分组的 memory，给 UI 画时间轴
 *     - POST /memory/clear              一键清空我所有 agent 记忆（带 confirm）
 *
 * 设计要点：
 *   - 都强 JwtAuthGuard，tenant 隔离
 *   - clear 是不可逆的，需要 confirm 字符串保护
 *   - timeline 默认 30 天，最多 180 天（避免一次拉太多）
 *   - 分组键 = updatedAt 的 yyyy-mm-dd（按 tenant 时区简化为 UTC）
 */

const MAX_DAYS = 180;
const DEFAULT_DAYS = 30;

class ClearMemoryDto {
  @IsString()
  @IsIn(['CLEAR MY MEMORIES', '清空我的记忆'])
  confirm!: string;

  @IsOptional() @IsIn(['preference', 'brand', 'market', 'product', 'template', 'fact', 'other'])
  category?: string;
}

interface DayBucket {
  date: string; // yyyy-mm-dd
  count: number;
  items: Array<{
    id: string;
    key: string;
    value: string;
    category: string;
    createdAt: Date;
    updatedAt: Date;
    isNew: boolean; // createdAt 落在本桶内 => 当天新增
  }>;
}

@ApiTags('memory-timeline')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('memory')
export class MemoryTimelineController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * GET /memory/timeline?days=30&category=brand
   * 按 updatedAt 的日期分组返回 memories。
   * ⚠️ 路由声明顺序：这是一个 specific 子路径，需要在 memory.controller.ts 的
   * `Delete(':id')` catch-all 之前注册，否则 `timeline` 会被吃成 :id。这里通过
   * 独立 Controller 的方式声明，NestJS 在同 prefix 下会按声明顺序匹配，因此本
   * Controller 必须在 app.module.ts 里写在 MemoryController 之前。
   */
  @Get('timeline')
  @ApiOperation({ summary: '按日期分组浏览我的 agent 记忆' })
  async timeline(
    @CurrentUser() user: AuthUser,
    @Query('days') daysStr?: string,
    @Query('category') category?: string,
  ): Promise<{ days: number; buckets: DayBucket[]; totalMemories: number; firstSeenAt: string | null }> {
    let days = parseInt(daysStr ?? String(DEFAULT_DAYS), 10);
    if (!Number.isFinite(days) || days <= 0) days = DEFAULT_DAYS;
    if (days > MAX_DAYS) days = MAX_DAYS;

    const since = new Date(Date.now() - days * 86_400_000);

    const rows = await this.prisma.userMemory.findMany({
      where: {
        tenantId: user.tenantId,
        userId: user.userId,
        updatedAt: { gte: since },
        ...(category ? { category: category as any } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    // 分桶：updatedAt 的 yyyy-mm-dd
    const buckets = new Map<string, DayBucket>();
    for (const r of rows) {
      const key = r.updatedAt.toISOString().slice(0, 10);
      const isNew =
        r.createdAt.toISOString().slice(0, 10) === key;
      const b =
        buckets.get(key) ??
        ({ date: key, count: 0, items: [] } as DayBucket);
      b.items.push({
        id: r.id,
        key: r.key,
        value: r.value,
        category: String(r.category),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        isNew,
      });
      b.count++;
      buckets.set(key, b);
    }

    // 全局统计：用户总记忆数 + 第一次记忆时间
    const [totalMemories, oldest] = await Promise.all([
      this.prisma.userMemory.count({
        where: { tenantId: user.tenantId, userId: user.userId },
      }),
      this.prisma.userMemory.findFirst({
        where: { tenantId: user.tenantId, userId: user.userId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);

    return {
      days,
      buckets: Array.from(buckets.values()).sort((a, b) =>
        a.date < b.date ? 1 : a.date > b.date ? -1 : 0,
      ),
      totalMemories,
      firstSeenAt: oldest?.createdAt.toISOString() ?? null,
    };
  }

  /**
   * GET /memory/stats — 按 category 的分布 + 最近 7 天的新增曲线
   * 让用户能一眼看出 agent 在记些什么类的事。
   */
  @Get('stats')
  @ApiOperation({ summary: '记忆按类别分布 + 最近 7 天新增曲线' })
  async stats(@CurrentUser() user: AuthUser) {
    const since7d = new Date(Date.now() - 7 * 86_400_000);
    const [byCategory, all, recent] = await Promise.all([
      this.prisma.userMemory.groupBy({
        by: ['category'],
        where: { tenantId: user.tenantId, userId: user.userId },
        _count: { _all: true },
      }) as any,
      this.prisma.userMemory.count({
        where: { tenantId: user.tenantId, userId: user.userId },
      }),
      this.prisma.userMemory.findMany({
        where: {
          tenantId: user.tenantId,
          userId: user.userId,
          createdAt: { gte: since7d },
        },
        select: { createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    // 7 天滚动条
    const days7: Array<{ date: string; count: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000);
      days7.push({ date: d.toISOString().slice(0, 10), count: 0 });
    }
    for (const r of recent) {
      const key = r.createdAt.toISOString().slice(0, 10);
      const slot = days7.find((s) => s.date === key);
      if (slot) slot.count++;
    }

    return {
      total: all,
      byCategory: (byCategory as any[]).map((r) => ({
        category: String(r.category),
        count: r._count._all,
      })),
      recent7d: days7,
    };
  }

  /**
   * POST /memory/clear — 一键清空我所有 agent 记忆
   * 需要 confirm 字符串，避免误删
   * 可选 category 限定只清某一类
   */
  @Post('clear')
  @ApiOperation({ summary: '清空我的全部 agent 记忆（不可逆）' })
  @HttpCode(HttpStatus.OK)
  async clear(@CurrentUser() user: AuthUser, @Body() dto: ClearMemoryDto) {
    if (!dto.confirm) {
      throw new BadRequestException('需在 confirm 字段输入 CLEAR MY MEMORIES 以确认');
    }
    const result = await this.prisma.userMemory.deleteMany({
      where: {
        tenantId: user.tenantId,
        userId: user.userId,
        ...(dto.category ? { category: dto.category as any } : {}),
      },
    });
    return {
      cleared: true,
      deleted: result.count,
      category: dto.category ?? 'all',
    };
  }
}
