import { IsOptional, IsString, IsInt, IsIn, Min, Max, MaxLength, IsUUID } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const MARKETPLACES = ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'] as const;
type Marketplace = (typeof MARKETPLACES)[number];

export class IngestReviewsDto {
  @ApiProperty({ description: 'Amazon ASIN (10 字符)', example: 'B0CXYZ1234' })
  @IsString()
  @MaxLength(20)
  asin!: string;

  @ApiProperty({ description: '市场代码', enum: MARKETPLACES, example: 'US' })
  @IsIn(MARKETPLACES as readonly string[])
  marketplace!: Marketplace;

  @ApiPropertyOptional({ description: '采集来源', enum: ['sp_api', 'scrape', 'upload'] })
  @IsOptional()
  @IsIn(['sp_api', 'scrape', 'upload'])
  source?: 'sp_api' | 'scrape' | 'upload';
}

export class ClusterReviewsDto {
  @ApiProperty({ description: 'Amazon ASIN', example: 'B0CXYZ1234' })
  @IsString()
  @MaxLength(20)
  asin!: string;

  @ApiPropertyOptional({ description: '只分析 since 之后的评论 ISO 时间' })
  @IsOptional()
  @IsString()
  since?: string;
}

export class ListReviewsQueryDto {
  @ApiProperty({ description: 'Amazon ASIN' })
  @IsString()
  @MaxLength(20)
  asin!: string;

  @ApiPropertyOptional({ enum: ['positive', 'neutral', 'negative'] })
  @IsOptional()
  @IsIn(['positive', 'neutral', 'negative'])
  sentiment?: 'positive' | 'neutral' | 'negative';

  @ApiPropertyOptional({ description: '按 theme label 过滤' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  theme?: string;

  @ApiPropertyOptional({ description: '页码 1-based', default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ description: '每页 (默认 25, 最大 100)', default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class PushToListingDto {
  @ApiProperty({ description: '目标 Listing-Studio draft id' })
  @IsUUID()
  draftId!: string;
}
