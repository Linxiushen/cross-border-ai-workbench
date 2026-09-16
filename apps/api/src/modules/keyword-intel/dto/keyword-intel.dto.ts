import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Length, Min } from 'class-validator';

const MARKETPLACES = ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'];

export class ReverseAsinDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  asins!: string[];

  @IsString()
  @IsIn(MARKETPLACES)
  marketplace!: string;
}

export class ExpandSeedDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsString({ each: true })
  seedKeywords!: string[];

  @IsString()
  @IsIn(MARKETPLACES)
  marketplace!: string;
}

export class CreateTrackerDto {
  @IsString()
  @Length(8, 20)
  asin!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  keywords!: string[];

  @IsString()
  @IsIn(MARKETPLACES)
  marketplace!: string;

  @IsOptional()
  @IsString()
  @IsIn(['hourly', 'daily', 'weekly'])
  frequency?: string;
}

export class ListTermsQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsString()
  cluster?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  minVolume?: number;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  limit?: number;
}

export class ClusterTermsDto {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  termIds!: string[];
}
