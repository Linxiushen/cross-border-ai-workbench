import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { ReviewMiningService } from './review-mining.service';
import {
  IngestReviewsDto,
  ClusterReviewsDto,
  ListReviewsQueryDto,
  PushToListingDto,
} from './dto/review-mining.dto';

/**
 * Review Mining / VOC controller.
 *
 * 所有路由都 @UseGuards(JwtAuthGuard), tenantId 从 @CurrentUser() 取, 不接受 body 里的 tenantId.
 */
@ApiTags('review-mining')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('review-mining')
export class ReviewMiningController {
  constructor(private readonly svc: ReviewMiningService) {}

  @Post('ingest')
  @ApiOperation({
    summary: '触发评论采集',
    description: '入参 {asin, marketplace, source?} — 入队评论抓取/SP-API 拉取, 返回 jobId 用于轮询。',
  })
  async ingest(@CurrentUser() user: AuthUser, @Body() dto: IngestReviewsDto) {
    return this.svc.ingestReviews(user.tenantId, dto.asin, dto.marketplace, dto.source);
  }

  @Post('cluster')
  @ApiOperation({
    summary: '触发主题挖掘',
    description: 'embedding 聚类 + LLM 主题打标, 输出 ReviewThemeReport (含 painPoints / featureRequests / usageScenarios)。',
  })
  async cluster(@CurrentUser() user: AuthUser, @Body() dto: ClusterReviewsDto) {
    return this.svc.extractThemes(user.tenantId, dto.asin, dto.since);
  }

  @Get('reports/:asin')
  @ApiOperation({ summary: '获取该 ASIN 最新的 ReviewThemeReport' })
  async getLatest(@CurrentUser() user: AuthUser, @Param('asin') asin: string) {
    return this.svc.getLatestReport(user.tenantId, asin);
  }

  @Get('reviews')
  @ApiOperation({
    summary: '分页列出原始评论',
    description: 'query: asin (必填), sentiment / theme / page / pageSize 可选。',
  })
  async listReviews(@CurrentUser() user: AuthUser, @Query() q: ListReviewsQueryDto) {
    return this.svc.listReviews(user.tenantId, {
      asin: q.asin,
      sentiment: q.sentiment,
      theme: q.theme,
      page: q.page,
      pageSize: q.pageSize,
    });
  }

  @Post('reports/:id/push-to-listing')
  @ApiOperation({
    summary: '把 pain points 推送到 Listing-Studio',
    description: '把 ReviewThemeReport 中的 pain points 转为 listing draft suggestions, 供 listing-studio 引用。',
  })
  async pushToListing(
    @CurrentUser() user: AuthUser,
    @Param('id') reportId: string,
    @Body() dto: PushToListingDto,
  ) {
    return this.svc.linkToListingDraft(user.tenantId, reportId, dto.draftId);
  }
}
