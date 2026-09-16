import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { KeywordIntelService } from './keyword-intel.service';
import {
  ReverseAsinDto,
  ExpandSeedDto,
  CreateTrackerDto,
  ListTermsQueryDto,
  ClusterTermsDto,
} from './dto/keyword-intel.dto';

/**
 * KeywordIntelController — 关键词情报 HTTP 入口。
 *
 * 路由前缀 v1/keyword/intel,与其他 v1/* 模块对齐。所有路由都强制 JwtAuthGuard,
 * tenantId 全部从 user.tenantId 取(永远不从 body / query 信任)。
 */
@ApiTags('keyword-intel')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('keyword/intel')
export class KeywordIntelController {
  constructor(private readonly service: KeywordIntelService) {}

  @Post('reverse-asin')
  @ApiOperation({ summary: 'Reverse-ASIN: 推断竞品 ASIN 当前在收割哪些关键词' })
  async reverseAsin(@CurrentUser() user: AuthUser, @Body() dto: ReverseAsinDto) {
    const r = await this.service.reverseAsin(user.tenantId, dto.asins, dto.marketplace);
    // provenance tells the client these keywords are LLM-inferred and carry no real
    // search-volume / CPC data — surfaced so the web UI can label them honestly.
    return { jobId: r.jobId, persistedTerms: r.persistedTerms, clusters: r.clusters, provenance: r.provenance };
  }

  @Post('expand')
  @ApiOperation({ summary: 'Seed expand: LLM 把种子词扩成主题化长尾词' })
  async expand(@CurrentUser() user: AuthUser, @Body() dto: ExpandSeedDto) {
    const terms = await this.service.expandSeed(user.tenantId, dto.seedKeywords, dto.marketplace);
    return { count: terms.length, terms };
  }

  @Post('trackers')
  @ApiOperation({ summary: '创建一个 ASIN 关键词排名追踪器' })
  async createTracker(@CurrentUser() user: AuthUser, @Body() dto: CreateTrackerDto) {
    const tracker = await this.service.trackKeywords(
      user.tenantId,
      dto.asin,
      dto.keywords,
      dto.marketplace,
      dto.frequency,
    );
    return { tracker };
  }

  @Get('trackers/:asin')
  @ApiOperation({ summary: '获取某 ASIN 最新追踪器 + 排名历史时序' })
  async getTracker(@CurrentUser() user: AuthUser, @Param('asin') asin: string) {
    return this.service.getTrackerByAsin(user.tenantId, asin);
  }

  @Get('terms')
  @ApiOperation({ summary: '分页列出 KeywordTerm(支持搜索 / 聚类 / 最小搜索量过滤)' })
  async listTerms(@CurrentUser() user: AuthUser, @Query() q: ListTermsQueryDto) {
    return this.service.listTerms(user.tenantId, {
      q: q.q,
      clusterId: q.cluster,
      minVolume: q.minVolume,
      limit: q.limit,
      cursor: q.cursor,
    });
  }

  @Post('clusters/:id/narrate')
  @ApiOperation({ summary: 'LLM 为指定聚类写一段叙事 + 建议' })
  async narrate(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.narrateCluster(user.tenantId, id);
  }

  @Post('clusters/recompute')
  @ApiOperation({ summary: '用向量重新对一组 termIds 做聚类' })
  async recompute(@CurrentUser() user: AuthUser, @Body() dto: ClusterTermsDto) {
    const clusters = await this.service.clusterTerms(user.tenantId, dto.termIds);
    return { count: clusters.length, clusters };
  }

  @Post('trackers/:id/snapshot')
  @ApiOperation({ summary: '立即对 tracker 的所有关键词拍一次排名快照(cron 也走这条)' })
  async snapshot(@CurrentUser() _user: AuthUser, @Param('id') id: string) {
    const snaps = await this.service.snapshotRanks(id);
    return { count: snaps.length, snapshots: snaps };
  }
}
