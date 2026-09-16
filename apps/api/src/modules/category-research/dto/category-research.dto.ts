import { IsArray, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class CreateProjectDto {
  @IsString() @MaxLength(120)
  name!: string;

  @IsString() @MaxLength(60)
  category!: string;

  @IsOptional() @IsString() @MaxLength(16)
  marketplace?: string;

  @IsOptional() @IsString() @MaxLength(60)
  tagSchema?: string;

  @IsOptional() @IsInt() @Min(1)
  monthsBack?: number;

  @IsOptional() @IsInt() @Min(1)
  topN?: number;

  @IsOptional() @IsInt() @Min(0)
  minMonthlyRevenue?: number;
}

export class AddSnapshotsDto {
  /** CategorySnapshotRow[] —— 服务端会过滤无效行(缺 asin/yearMonth) */
  @IsArray()
  rows!: any[];

  @IsOptional() @IsString() @MaxLength(40)
  source?: string;
}

export class EnrichDto {
  /** 并发 worker 数(各自独立浏览器会话),默认 3,上限 6 */
  @IsOptional() @IsInt() @Min(1)
  concurrency?: number;

  /** 每批认领条数,默认 20 */
  @IsOptional() @IsInt() @Min(1)
  batchSize?: number;
}
