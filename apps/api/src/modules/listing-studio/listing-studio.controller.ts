import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '../../common/current-user.decorator';
import { Idempotent } from '../../common/idempotency/idempotency.decorator';
import { ListingStudioService } from './listing-studio.service';
import {
  AuditDraftDto,
  CreateDraftDto,
  GenerateCopyDto,
  ListDraftsQueryDto,
  FinalizeDraftDto,
  SaveDraftVersionDto,
} from './dto/listing-studio.dto';

/**
 * Controller path `/v1/listing/studio` —— gateway prefix `/api` + global `/v1`
 * gives the spec'd surface `POST /listing-studio/drafts` (URL alias kept on the
 * frontend side; backend prefers `/listing/studio` to match category nesting).
 */
@ApiTags('listing-studio')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('listing/studio')
export class ListingStudioController {
  constructor(private readonly studio: ListingStudioService) {}

  @Post('drafts')
  @Idempotent({ ttl: '24h', endpoint: 'POST /v1/listing/studio/drafts' })
  @ApiOperation({ summary: '创建 Listing 草稿（基于 ASIN 或种子关键词 + 卖点）' })
  createDraft(@CurrentUser() user: AuthUser, @Body() dto: CreateDraftDto) {
    return this.studio.createDraft(user.tenantId, user.userId, dto);
  }

  @Get('drafts')
  @ApiOperation({ summary: '列出当前租户的 Listing 草稿（分页）' })
  listDrafts(@CurrentUser() user: AuthUser, @Query() query: ListDraftsQueryDto) {
    return this.studio.listDrafts(user.tenantId, query);
  }

  @Get('drafts/:id')
  @ApiOperation({ summary: '获取草稿详情（含最新 version + 最新 audit report）' })
  getDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.studio.getDraft(user.tenantId, id);
  }

  @Post('drafts/:id/generate')
  @ApiOperation({ summary: 'LLM 生成 title / bullets / description / backend search terms' })
  generate(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GenerateCopyDto,
  ) {
    return this.studio.generateCopy(user.tenantId, user.userId, id, dto);
  }

  @Post('drafts/:id/audit')
  @ApiOperation({ summary: '按 COSMO/Rufus 规则审计当前 version，输出 6 维分数 + 建议' })
  audit(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AuditDraftDto,
  ) {
    return this.studio.auditDraft(user.tenantId, user.userId, id, dto);
  }

  @Post('drafts/:id/publish')
  @ApiOperation({ summary: '旧发布入口：明确拒绝未实现的外部上架，请使用内容定稿入口' })
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.studio.publishDraft(user.tenantId, user.userId, id);
  }

  @Post('drafts/:id/versions')
  @ApiOperation({ summary: '保存编辑为新版本，并要求重新审计' })
  saveVersion(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveDraftVersionDto,
  ) {
    return this.studio.saveDraftVersion(user.tenantId, user.userId, id, dto);
  }

  @Post('drafts/:id/finalize')
  @ApiOperation({ summary: '定稿已审计的本地版本；不调用店铺 API，不代表外部上架' })
  finalize(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: FinalizeDraftDto,
  ) {
    return this.studio.finalizeDraft(user.tenantId, user.userId, id, dto);
  }
}
