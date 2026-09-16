import {
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../../common/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';
import { Quota } from '../../common/quota/quota.decorator';
import { OpportunityFinderService } from './opportunity-finder.service';
import {
  AddNicheWatchDto,
  AsinSnapshotQueryDto,
  CompareNichesDto,
  CreateScanDto,
  ExportScanQueryDto,
  GenerateBriefDto,
  ListScansQueryDto,
  NicheSnapshotsQueryDto,
  PromoteToWatchlistDto,
} from './dto/opportunity-finder.dto';

@ApiTags('opportunity-finder')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('opportunity-finder')
export class OpportunityFinderController {
  private readonly logger = new Logger(OpportunityFinderController.name);

  constructor(private readonly svc: OpportunityFinderService) {}

  @Post('scans')
  @Quota({ target: 'opportunity.createScan' })
  @Idempotent({ ttl: '24h', endpoint: 'POST /v1/opportunity/finder/scans' })
  @ApiOperation({ summary: '提交一次选品机会扫描 (异步)' })
  async createScan(@CurrentUser() user: AuthUser, @Body() dto: CreateScanDto) {
    const scan = await this.svc.createScan(user.tenantId, user.userId, dto);
    return { scan };
  }

  @Get('scans')
  @ApiOperation({ summary: '我的扫描记录列表 (含 top niches)' })
  async listScans(@CurrentUser() user: AuthUser, @Query() q: ListScansQueryDto) {
    return this.svc.listScans(user.tenantId, q.limit ?? 30, q.cursor);
  }

  // 注意: /stats 必须声明在 /scans/:id 之前, 避免被 :id 路由吞掉.
  // (Nest 按声明顺序匹配路由 — 虽然 'stats' 与 'scans/:id' 一级路径不同，
  //  但保持顺序更稳妥；同时与 KPI 一屏总览页面对齐.)
  @Get('stats')
  @ApiOperation({ summary: '选品机会发现 - 总览 KPI 聚合 (tenant-scoped)' })
  async getStats(@CurrentUser() user: AuthUser) {
    return this.svc.getStats(user.tenantId);
  }

  @Get('scans/:id')
  @ApiOperation({ summary: '扫描详情 + 所有 niche 排名' })
  async getScan(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.getScan(user.tenantId, id);
  }

  @Post('scans/:id/run')
  @Idempotent({ ttl: '1h', endpoint: 'POST /v1/opportunity/finder/scans/:id/run' })
  @ApiOperation({ summary: '手动触发/重跑扫描 (异步, 立即返回, 进度走 SSE)' })
  async runScan(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    // 防越权 + 存在性: tenant-scoped 查询,缺失抛 404
    const { scan } = await this.svc.getScan(user.tenantId, id);

    // Fire-and-forget: 调用 runScan 但不 await,让 HTTP 立刻回 202.
    // 客户端拿到 { accepted, scanId } 后立刻打开 SSE (GET scans/:id/stream),
    // 全部进度走 OpportunityPipelineBus 推送,不再占用这条 HTTP 连接.
    //
    // setImmediate 是为了把 promise 入队推迟到 next tick — 避免 runScan
    // 内部的同步抛错 (e.g. 找不到 scan) 同步进入 .catch 把 logger 在响应
    // flush 之前打印,造成日志和响应顺序不直观.
    setImmediate(() => {
      this.svc.runScan(id).catch((e: any) => {
        this.logger.error(
          `runScan ${id} background failed: ${e?.message ?? e}`,
        );
      });
    });

    return {
      accepted: true,
      scanId: scan.id,
      status: 'queued',
      streamUrl: `/api/v1/opportunity-finder/scans/${scan.id}/stream`,
    };
  }

  @Post('niches/:id/brief')
  @ApiOperation({ summary: 'LLM 生成产品开发 brief (avatar / 竞品弱点 / USP)' })
  async generateBrief(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GenerateBriefDto,
  ) {
    const brief = await this.svc.generateBrief(user.tenantId, id, dto ?? {});
    return { brief };
  }

  @Post('niches/:id/watch')
  @ApiOperation({ summary: '把 niche 的 top ASIN 加入 Watchlist' })
  async promote(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: PromoteToWatchlistDto,
  ) {
    return this.svc.promoteToWatchlist(user.tenantId, user.userId, id, dto ?? {});
  }

  @Get('asin-snapshots')
  @ApiOperation({ summary: '查询 ASIN 快照 (按 niche / asin / scanId 过滤)' })
  async snapshots(@CurrentUser() user: AuthUser, @Query() q: AsinSnapshotQueryDto) {
    return this.svc.listAsinSnapshots(user.tenantId, {
      niche: q.niche,
      asin: q.asin,
      scanId: q.scanId,
      limit: q.limit,
      cursor: q.cursor,
    });
  }

  // ──────────────────────────────────────────────────────────
  //  Watchlist (niche-level — separate from cross-module ASIN watchlist)
  // ──────────────────────────────────────────────────────────
  @Post('watchlist')
  @ApiOperation({ summary: '把一个 niche 加入观察列表 (niche 级，含 snooze/alerts)' })
  async addToWatchlist(
    @CurrentUser() user: AuthUser,
    @Body() dto: AddNicheWatchDto,
  ) {
    return this.svc.addToWatchlist(user.tenantId, dto);
  }

  @Delete('watchlist/:nicheId')
  @ApiOperation({ summary: '从 niche 观察列表移除' })
  async removeFromWatchlist(
    @CurrentUser() user: AuthUser,
    @Param('nicheId', new ParseUUIDPipe()) nicheId: string,
  ) {
    return this.svc.removeFromWatchlist(user.tenantId, nicheId);
  }

  @Get('watchlist')
  @ApiOperation({ summary: '我的 niche 观察列表 (含 niche 详情 + 最新评分)' })
  async listWatchlist(@CurrentUser() user: AuthUser) {
    return this.svc.listWatchlist(user.tenantId);
  }

  // ──────────────────────────────────────────────────────────
  //  Niche score snapshots (history / trend)
  // ──────────────────────────────────────────────────────────
  @Post('niches/:id/snapshot')
  @ApiOperation({ summary: '为 niche 拍一次评分快照 (demand/competition/margin/trend/seasonality/total)' })
  async snapshotNiche(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.snapshotNiche(user.tenantId, id);
  }

  @Get('niches/:id/snapshots')
  @ApiOperation({ summary: '查询 niche 的评分历史 (默认 30 天)' })
  async getNicheSnapshots(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: NicheSnapshotsQueryDto,
  ) {
    return this.svc.getNicheSnapshots(user.tenantId, id, q.days ?? 30);
  }

  // ──────────────────────────────────────────────────────────
  //  Niche detail (full)
  // ──────────────────────────────────────────────────────────
  @Get('niches/:id')
  @ApiOperation({ summary: 'niche 完整详情 (含最新 snapshot + 最近 brief + 竞品 ASIN)' })
  async getNicheDetail(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.svc.getNicheDetail(user.tenantId, id);
  }

  // ──────────────────────────────────────────────────────────
  //  Compare (side-by-side score matrix)
  // ──────────────────────────────────────────────────────────
  @Post('compare')
  @ApiOperation({ summary: '对比多个 niche (返回评分矩阵 + 持久化 compare session)' })
  async compareNiches(
    @CurrentUser() user: AuthUser,
    @Body() dto: CompareNichesDto,
  ) {
    return this.svc.compareNiches(user.tenantId, dto.nicheIds);
  }

  // ──────────────────────────────────────────────────────────
  //  Export
  // ──────────────────────────────────────────────────────────
  @Post('scans/:id/export')
  @ApiOperation({ summary: '导出扫描结果 (csv / json)' })
  async exportScan(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: ExportScanQueryDto,
  ) {
    return this.svc.exportScan(user.tenantId, id, q.format ?? 'json');
  }
}
