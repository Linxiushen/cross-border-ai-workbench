import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsInt,
  Min,
  IsIn,
  IsOptional,
  IsDateString,
  IsUUID,
} from 'class-validator';

export const PROFIT_PERIODS = ['d', 'w', 'm'] as const;
export type ProfitPeriod = (typeof PROFIT_PERIODS)[number];

export const PROFIT_DIMENSIONS = ['margin', 'fees', 'adSpend', 'refunds'] as const;
export type ProfitDimension = (typeof PROFIT_DIMENSIONS)[number];

export const ANOMALY_SEVERITIES = ['low', 'med', 'high'] as const;
export type AnomalySeverity = (typeof ANOMALY_SEVERITIES)[number];

/** POST /profit-pulse/cogs */
export class UpsertCostProfileDto {
  @ApiProperty({ example: 'SKU-001' })
  @IsString()
  sku!: string;

  @ApiProperty({ description: '单件 COGS, cents', example: 350 })
  @IsInt()
  @Min(0)
  unitCogsCents!: number;

  @ApiPropertyOptional({ description: '头程运费/采购, cents', example: 120 })
  @IsOptional()
  @IsInt()
  @Min(0)
  inboundCostCents?: number;

  @ApiPropertyOptional({ description: '包装, cents', example: 25 })
  @IsOptional()
  @IsInt()
  @Min(0)
  packagingCostCents?: number;

  @ApiPropertyOptional({ description: '其它分摊, cents', example: 15 })
  @IsOptional()
  @IsInt()
  @Min(0)
  otherCostCents?: number;

  @ApiPropertyOptional({ description: '生效起始时间 ISO 8601' })
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;
}

/** POST /profit-pulse/rollup/run */
export class RunRollupDto {
  @ApiProperty({ enum: PROFIT_PERIODS, example: 'd' })
  @IsIn(PROFIT_PERIODS as unknown as string[])
  period!: ProfitPeriod;

  @ApiPropertyOptional({ description: '聚合起始时间 ISO 8601, 默认 30 天前' })
  @IsOptional()
  @IsDateString()
  since?: string;
}

/** GET /profit-pulse/skus query */
export class ListSnapshotsQueryDto {
  @ApiProperty({ enum: PROFIT_PERIODS, example: 'd' })
  @IsIn(PROFIT_PERIODS as unknown as string[])
  period!: ProfitPeriod;

  @ApiPropertyOptional({
    description: '排序字段',
    enum: ['marginPct', 'netProfitCents', 'revenueCents', 'adSpendCents', 'unitsSold'],
    example: 'marginPct',
  })
  @IsOptional()
  @IsIn(['marginPct', 'netProfitCents', 'revenueCents', 'adSpendCents', 'unitsSold'])
  sort?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], example: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  dir?: 'asc' | 'desc';

  @ApiPropertyOptional({ description: 'page (1-based)', example: 1 })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ description: 'page size, max 200', example: 50 })
  @IsOptional()
  pageSize?: number;
}

/** GET /profit-pulse/anomalies query */
export class ListAnomaliesQueryDto {
  @ApiPropertyOptional({ enum: ANOMALY_SEVERITIES })
  @IsOptional()
  @IsIn(ANOMALY_SEVERITIES as unknown as string[])
  severity?: AnomalySeverity;

  @ApiPropertyOptional({ description: '起始时间 ISO 8601' })
  @IsOptional()
  @IsDateString()
  since?: string;
}

/** POST /profit-pulse/anomalies/:id/explain — id param */
export class AnomalyIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}
