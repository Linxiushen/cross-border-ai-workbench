import { Body, Controller, Get, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { CategoryResearchService } from './category-research.service';
import { AddSnapshotsDto, CreateProjectDto, EnrichDto } from './dto/category-research.dto';

/**
 * 品类调研 Agent —— 采集→合并→富化→分析 四阶段流水线的 HTTP 入口。
 * tenantId 取自 JWT,不信任 body。
 */
@ApiTags('category-research')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('category-research')
export class CategoryResearchController {
  constructor(private readonly svc: CategoryResearchService) {}

  @Post('projects')
  @ApiOperation({ summary: '创建一个品类调研项目' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProjectDto) {
    return this.svc.createProject(user.tenantId, user.userId, dto);
  }

  @Get('projects')
  @ApiOperation({ summary: '列出本租户的调研项目' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.listProjects(user.tenantId);
  }

  @Get('projects/:id')
  @ApiOperation({ summary: '项目详情 + 各阶段进度统计' })
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.getProject(user.tenantId, id);
  }

  // ── 阶段 1:采集(走数据源;未接入会返回明确错误)
  @Post('projects/:id/ingest')
  @ApiOperation({ summary: '启动后台采集:按月调用数据源拉 TOP-N ASIN 落快照(轮询项目状态看进度)' })
  ingest(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.startIngest(user.tenantId, id);
  }

  // ── 手动灌快照(没接数据源时跑通后续 / 导入用)
  @Post('projects/:id/snapshots')
  @ApiOperation({ summary: '手动批量灌入月度快照(CategorySnapshotRow[])' })
  addSnapshots(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: AddSnapshotsDto) {
    return this.svc.addSnapshots(user.tenantId, id, dto.rows, dto.source ?? 'manual');
  }

  // ── 阶段 2:合并
  @Post('projects/:id/merge')
  @ApiOperation({ summary: '合并:快照去重成唯一 ASIN 主记录 + 月度时间序列' })
  merge(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.runMerge(user.tenantId, id);
  }

  // ── 阶段 3:富化(后台任务,立即返回;轮询 GET projects/:id 看进度)
  @Post('projects/:id/enrich')
  @ApiOperation({ summary: '启动后台标签富化(bounded 并发 + 断点续跑 + 崩溃恢复);轮询项目状态看 stats 进度' })
  enrich(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: EnrichDto) {
    return this.svc.startEnrich(user.tenantId, id, { concurrency: dto.concurrency, batchSize: dto.batchSize });
  }

  // ── 阶段 4:分析
  @Post('projects/:id/analyze')
  @ApiOperation({ summary: '分析:确定性聚合出月度/季度/市占/竞品等指标,生成报告' })
  analyze(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.runAnalyze(user.tenantId, id);
  }

  @Get('projects/:id/report')
  @ApiOperation({ summary: '取最新分析报告(供前端出图)' })
  report(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.svc.latestReport(user.tenantId, id);
  }

  @Get('projects/:id/records')
  @ApiOperation({ summary: '列出富化后的 ASIN 记录(needsReview=1 看待人工校验的)' })
  records(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('needsReview') needsReview?: string) {
    return this.svc.listRecords(user.tenantId, id, {
      needsReview: needsReview == null ? undefined : needsReview === 'true' || needsReview === '1',
    });
  }

  @Get('projects/:id/export.csv')
  @ApiOperation({ summary: '导出标签宽表 CSV(Excel 友好,含 BOM;富化中途也能导已完成部分)' })
  async exportCsv(@CurrentUser() user: AuthUser, @Param('id') id: string, @Res() res: Response) {
    const csv = await this.svc.exportCsv(user.tenantId, id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="category-research-${id}.csv"`);
    res.send(csv);
  }
}
