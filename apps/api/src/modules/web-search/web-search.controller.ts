import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WebSearchService } from './web-search.service';

class WebSearchDto {
  @IsString()
  @MaxLength(400)
  query!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  count?: number;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  market?: string;

  @IsOptional()
  @IsIn(['day', 'week', 'month', 'year'])
  freshness?: 'day' | 'week' | 'month' | 'year';
}

class WebFetchDto {
  @IsString()
  @MaxLength(2048)
  url!: string;
}

/**
 * Web search HTTP entry. Lets the frontend / tools run a live web search and
 * fetch+extract a page. tenantId comes from JWT (not trusted from body).
 */
@ApiTags('web-search')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('web-search')
export class WebSearchController {
  constructor(private readonly svc: WebSearchService) {}

  @Post()
  @ApiOperation({ summary: '联网搜索：返回真实网页结果 + provenance（未配置 provider 时返回空 + unavailable）' })
  async search(@Body() dto: WebSearchDto) {
    return this.svc.search(dto.query, { count: dto.count, market: dto.market, freshness: dto.freshness });
  }

  @Post('fetch')
  @ApiOperation({ summary: '抓取单个 URL 并抽取正文（复用 ingestion readability）' })
  async fetch(@Body() dto: WebFetchDto) {
    const r = await this.svc.fetchAndExtract(dto.url);
    return r ?? { url: dto.url, title: null, text: '', error: 'fetch/extract failed or blocked' };
  }
}
