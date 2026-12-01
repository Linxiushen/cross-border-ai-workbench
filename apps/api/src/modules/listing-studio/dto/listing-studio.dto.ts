import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const MARKETPLACES = ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA'] as const;
type Marketplace = (typeof MARKETPLACES)[number];

export class CreateDraftDto {
  @ApiPropertyOptional({ description: '已上架 ASIN — 用于以现有 listing 为蓝本' })
  @IsOptional()
  @IsString()
  @Length(10, 10)
  asin?: string;

  @ApiProperty({ enum: MARKETPLACES, description: '目标市场' })
  @IsIn(MARKETPLACES as unknown as string[])
  marketplace!: Marketplace;

  @ApiProperty({ type: [String], description: '种子关键词 1~50 个' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  seedKeywords!: string[];

  @ApiProperty({ type: [String], description: '产品特性 / 卖点 1~20 条' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  productFeatures!: string[];

  @ApiPropertyOptional({ description: '品牌名（可选）' })
  @IsOptional()
  @IsString()
  @Length(1, 80)
  brand?: string;

  @ApiPropertyOptional({ description: '品类（可选，e.g. "yoga mat"）' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  category?: string;
}

export class GenerateCopyDto {
  @ApiPropertyOptional({
    enum: ['haiku', 'sonnet', 'opus'],
    description: '模型档位；默认 sonnet（文案有创意需求）',
  })
  @IsOptional()
  @IsIn(['haiku', 'sonnet', 'opus'])
  modelTier?: 'haiku' | 'sonnet' | 'opus';

  @ApiPropertyOptional({ description: '语气 / 风格指令；默认 "premium, benefit-led"' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  tone?: string;
}

export class AuditDraftDto {
  @ApiPropertyOptional({
    type: [String],
    description: '关键词词库 — 用于覆盖率分析；缺省回退 seedKeywords',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  keywordBank?: string[];
}

export class FinalizeDraftDto {
  @IsUUID()
  expectedVersionId!: string;
}

export class SaveDraftVersionDto extends FinalizeDraftDto {
  @IsString()
  @Length(1, 200)
  title!: string;

  @IsArray()
  @ArrayMinSize(5)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @Length(1, 500, { each: true })
  bullets!: string[];

  @IsString()
  @Length(1, 2000)
  description!: string;

  @IsString()
  @MaxLength(250)
  searchTerms!: string;
}

export class ListDraftsQueryDto {
  @ApiPropertyOptional({ description: '分页大小 1~100，默认 20' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: '分页游标（上一页末尾 createdAt ISO）' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: '按状态过滤' })
  @IsOptional()
  @IsIn(['draft', 'generated', 'audited', 'published', 'archived'])
  status?: string;
}
