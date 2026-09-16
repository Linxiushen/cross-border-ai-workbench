import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { DsarService } from './dsar.service';
import { PrismaService } from '../../common/prisma.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';

/**
 * 自助 DSAR — 让用户自己一键提交导出/注销请求，不必走客服工单。
 *
 * 设计要点：
 *   - 所有写操作都是「记录请求 + 异步入队」；真正的删除仍由 admin 复核执行
 *     （见 dsar.service.ts 的 processDeletion，本控制器只负责落记录）
 *   - 7 天冷静期（COOL_OFF_DAYS）：再次提交注销前必须撤回旧请求，避免误点
 *   - 文档：本控制器挂在 /dsar/* 下，已存在的 admin DsarController 也挂在同一前缀，
 *     但只暴露 export / delete / list；本控制器补 /exports / /exports/:id/download
 *     / /delete-account / /exports/cancel/:id。⚠️ 由于 admin 路由 GET /dsar
 *     无 catch-all，无冲突；POST /dsar/export 在 admin 已存在 —— 这里复用相同的语义
 *     重新声明会重复，所以我们用 /dsar/self/* 子前缀避开冲突。
 */

const COOL_OFF_DAYS = 7;

class RequestExportDto {
  @IsOptional() @IsString() @Length(0, 200)
  note?: string;
}

class RequestDeletionDto {
  @IsString()
  @IsIn(['DELETE MY ACCOUNT', '注销我的账户'])
  confirm!: string;

  @IsOptional() @IsString() @Length(0, 500)
  reason?: string;
}

class CancelDto {
  @IsString() @Length(1, 200)
  reason!: string;
}

@ApiTags('dsar-self')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('dsar/self')
export class DsarSelfServeController {
  constructor(
    private readonly dsar: DsarService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * POST /dsar/self/export — 异步请求一份完整数据导出。
   * 同一用户 24h 内最多 3 次（防止滥用）。
   */
  @Post('export')
  @ApiOperation({ summary: '自助请求数据导出（异步）' })
  @HttpCode(HttpStatus.ACCEPTED)
  async requestExport(@CurrentUser() user: AuthUser, @Body() _dto: RequestExportDto) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await this.prisma.dsarRequest.count({
      where: {
        tenantId: user.tenantId,
        userId: user.userId,
        kind: 'export',
        createdAt: { gte: since },
      },
    });
    if (recent >= 3) {
      throw new BadRequestException('24 小时内最多发起 3 次导出请求，请稍后再试');
    }
    const req = await this.dsar.requestExport(user.tenantId, user.userId);
    return {
      id: req.id,
      status: req.status,
      etaSeconds: 60,
      message: '导出已加入队列，预计 1 分钟内完成。完成后可在本页下载。',
    };
  }

  /**
   * GET /dsar/self/exports — 我的导出请求历史
   * (注意：specific path 在前，先于 /dsar/self/exports/:id 声明)
   */
  @Get('exports')
  @ApiOperation({ summary: '查看我的所有数据导出请求' })
  async listExports(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
  ) {
    const take = Math.min(parseInt(limit ?? '50', 10) || 50, 100);
    const rows = await this.prisma.dsarRequest.findMany({
      where: { tenantId: user.tenantId, userId: user.userId, kind: 'export' },
      orderBy: { createdAt: 'desc' },
      take,
    });
    const now = Date.now();
    return {
      items: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status,
        createdAt: r.createdAt,
        finishedAt: r.finishedAt,
        expiresAt: r.downloadExpiresAt,
        expired:
          r.downloadExpiresAt != null && r.downloadExpiresAt.getTime() < now,
        canDownload:
          r.status === 'ready' &&
          r.downloadExpiresAt != null &&
          r.downloadExpiresAt.getTime() >= now,
        errorMsg: r.errorMsg,
      })),
      total: rows.length,
    };
  }

  /**
   * GET /dsar/self/exports/:id/download — 取得签名下载 URL（7 天 TTL，存在 DB）
   * 不直接代理流量，前端拿到 url 后浏览器自行 GET。
   */
  @Get('exports/:id/download')
  @ApiOperation({ summary: '获取数据导出下载链接' })
  async download(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const req = await this.prisma.dsarRequest.findFirst({
      where: { id, tenantId: user.tenantId, userId: user.userId, kind: 'export' },
    });
    if (!req) throw new NotFoundException('导出请求不存在');
    if (req.status !== 'ready' || !req.downloadUrl) {
      throw new BadRequestException(`导出尚未就绪，当前状态：${req.status}`);
    }
    if (req.downloadExpiresAt && req.downloadExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('下载链接已过期，请重新发起导出请求');
    }
    return {
      url: req.downloadUrl,
      expiresAt: req.downloadExpiresAt,
      mimeType: 'application/json',
    };
  }

  /**
   * POST /dsar/self/delete-account — 提交账户注销请求（异步、需人工复核）
   * 注意：仅记录请求 + 异步入队 admin processDeletion；真正硬删除在 admin/合规审批后执行。
   * 7 天冷静期：同一 user 已有 pending/processing 的注销请求时拒绝重复提交。
   */
  @Post('delete-account')
  @ApiOperation({ summary: '提交账户注销申请（异步审批）' })
  @HttpCode(HttpStatus.ACCEPTED)
  async deleteAccount(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestDeletionDto,
  ) {
    // 防呆：必须照样输入 “DELETE MY ACCOUNT” 或中文版
    if (!dto.confirm) {
      throw new BadRequestException('请在 confirm 字段输入 DELETE MY ACCOUNT 以确认');
    }

    // 同一 user 已有 pending/processing 的注销不允许再发
    const pending = await this.prisma.dsarRequest.findFirst({
      where: {
        tenantId: user.tenantId,
        userId: user.userId,
        kind: 'deletion',
        status: { in: ['requested', 'processing'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (pending) {
      throw new BadRequestException(
        `已有进行中的注销请求 (id=${pending.id})，请先取消旧请求再提交`,
      );
    }

    const req = await this.dsar.requestDeletion(user.tenantId, user.userId);
    const coolOffUntil = new Date(req.createdAt.getTime() + COOL_OFF_DAYS * 86_400_000);
    return {
      id: req.id,
      status: req.status,
      coolOffUntil,
      coolOffDays: COOL_OFF_DAYS,
      message: `已收到注销申请，将在 ${COOL_OFF_DAYS} 天后由合规团队执行。期间可登录本页撤回。`,
    };
  }

  /**
   * POST /dsar/self/delete-account/cancel/:id — 撤回 pending 注销请求
   * 把状态打到 expired + 记录原因
   */
  @Post('delete-account/cancel/:id')
  @ApiOperation({ summary: '撤回 pending 注销请求' })
  async cancelDeletion(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDto,
  ) {
    const req = await this.prisma.dsarRequest.findFirst({
      where: {
        id,
        tenantId: user.tenantId,
        userId: user.userId,
        kind: 'deletion',
      },
    });
    if (!req) throw new NotFoundException('注销请求不存在');
    if (!['requested', 'processing'].includes(req.status)) {
      throw new BadRequestException(`当前状态 (${req.status}) 不可撤回`);
    }
    await this.prisma.dsarRequest.update({
      where: { id },
      data: {
        status: 'expired',
        errorMsg: `[cancelled by user] ${dto.reason}`,
        finishedAt: new Date(),
      },
    });
    return { cancelled: true, id };
  }

  /**
   * GET /dsar/self/summary — 一站式概览：当前 pending 注销 + 最近导出
   * 前端 privacy 页用一次拿全。
   */
  @Get('summary')
  @ApiOperation({ summary: '隐私页概览（pending 注销 + 最近导出）' })
  async summary(@CurrentUser() user: AuthUser) {
    const [pendingDeletion, lastExport, exportCount, deletionHistory] = await Promise.all([
      this.prisma.dsarRequest.findFirst({
        where: {
          tenantId: user.tenantId,
          userId: user.userId,
          kind: 'deletion',
          status: { in: ['requested', 'processing'] },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.dsarRequest.findFirst({
        where: { tenantId: user.tenantId, userId: user.userId, kind: 'export' },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.dsarRequest.count({
        where: { tenantId: user.tenantId, userId: user.userId, kind: 'export' },
      }),
      this.prisma.dsarRequest.findMany({
        where: { tenantId: user.tenantId, userId: user.userId, kind: 'deletion' },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
    ]);
    return {
      pendingDeletion: pendingDeletion
        ? {
            id: pendingDeletion.id,
            status: pendingDeletion.status,
            createdAt: pendingDeletion.createdAt,
            coolOffUntil: new Date(
              pendingDeletion.createdAt.getTime() + COOL_OFF_DAYS * 86_400_000,
            ),
          }
        : null,
      lastExport: lastExport
        ? {
            id: lastExport.id,
            status: lastExport.status,
            createdAt: lastExport.createdAt,
            expiresAt: lastExport.downloadExpiresAt,
          }
        : null,
      exportCount,
      deletionHistory: deletionHistory.map((r) => ({
        id: r.id,
        status: r.status,
        createdAt: r.createdAt,
        finishedAt: r.finishedAt,
      })),
      coolOffDays: COOL_OFF_DAYS,
    };
  }
}
