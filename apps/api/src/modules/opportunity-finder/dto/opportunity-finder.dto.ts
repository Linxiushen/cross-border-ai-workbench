import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * DTOs for Opportunity Finder routes.
 *
 * Filter shape is open-ended (JSON) but we lock down a few standard fields
 * (minRevenue, maxReviews, priceMin/Max) so the LLM can reason about them.
 */

export class OpportunityFiltersDto {
  /** 最低估算月营收 (USD cents) — niche 没达到则丢弃 */
  @IsOptional()
  @IsInt()
  @Min(0)
  minRevenueCents?: number;

  /** 最多评论数 (评论越少越好做) */
  @IsOptional()
  @IsInt()
  @Min(0)
  maxReviews?: number;

  /** 最低评分 (避开烂品类) */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(5)
  minRating?: number;

  /** 价格区间 USD cents */
  @IsOptional()
  @IsInt()
  @Min(0)
  priceMinCents?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  priceMaxCents?: number;

  /** ASIN 最大返回数量，默认 60 */
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(200)
  maxAsins?: number;
}

export class CreateScanDto {
  /** 种子词 / 关键词 (与 category 二选一必填) */
  @IsOptional()
  @IsString()
  @MinLength(2)
  seedQuery?: string;

  /** 品类名 (e.g. 'kitchen-gadgets') */
  @IsOptional()
  @IsString()
  category?: string;

  /** 市场 e.g. US / UK / DE / JP */
  @IsString()
  marketplace!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => OpportunityFiltersDto)
  filters?: OpportunityFiltersDto;
}

export class ListScansQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class AsinSnapshotQueryDto {
  @IsOptional()
  @IsString()
  niche?: string;

  @IsOptional()
  @IsString()
  asin?: string;

  @IsOptional()
  @IsString()
  scanId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsString()
  cursor?: string;
}

export class GenerateBriefDto {
  /** 可选额外约束 (e.g. 'must avoid trademarked terms') */
  @IsOptional()
  @IsString()
  extraConstraints?: string;
}

export class PromoteToWatchlistDto {
  /** 限制只 promote top N 个 ASIN，避免一次性塞爆 watchlist。默认 10。 */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  topN?: number;

  /** 额外打 tag */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  /** 附加 note */
  @IsOptional()
  @IsString()
  note?: string;
}

// ──────────────────────────────────────────────────────────
// Niche-level watchlist / snapshots / compare / export
// ──────────────────────────────────────────────────────────

export class AddNicheWatchDto {
  @IsString()
  nicheId!: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class NicheSnapshotsQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  @Type(() => Number)
  days?: number;
}

export class CompareNichesDto {
  @IsArray()
  @IsString({ each: true })
  nicheIds!: string[];
}

export class ExportScanQueryDto {
  @IsOptional()
  @IsIn(['csv', 'json'])
  format?: 'csv' | 'json';
}
