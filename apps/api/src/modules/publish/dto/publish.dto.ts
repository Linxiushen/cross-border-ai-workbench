import {
  ArrayMaxSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString,
  IsUrl, Length, Matches, Max, MaxLength, Min,
} from 'class-validator';

/** Caller identity is deliberately absent; it always comes from the JWT. */
export class CreatePublishProductDto {
  @IsString()
  @Length(1, 120)
  @Matches(/\S/)
  sku!: string;

  @IsString()
  @Length(1, 500)
  @Matches(/\S/)
  title!: string;

  @IsString()
  @Length(1, 20000)
  description!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  bulletPoints?: string[];

  @IsInt()
  @Min(1)
  @Max(2147483647)
  priceCents!: number;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  quantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  category?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(250)
  @IsUrl({ protocols: ['https'], require_protocol: true }, { each: true })
  @MaxLength(2048, { each: true })
  images?: string[];

  @IsOptional()
  @IsObject()
  attributes?: Record<string, unknown>;
}

export class AddPublishTargetDto {
  @IsIn(['amazon', 'shopify', 'tiktok'])
  channel!: string;
}
