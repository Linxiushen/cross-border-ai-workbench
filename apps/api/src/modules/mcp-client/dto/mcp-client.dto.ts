import { IsBoolean, IsIn, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

export class CreateMcpServerDto {
  @IsString() @MaxLength(60)
  name!: string;

  @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  url!: string;

  @IsOptional() @IsIn(['streamable_http', 'sse'])
  transport?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  authHeader?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;
}

export class UpdateMcpServerDto {
  @IsOptional() @IsString() @MaxLength(60)
  name?: string;

  @IsOptional() @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  url?: string;

  @IsOptional() @IsIn(['streamable_http', 'sse'])
  transport?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  authHeader?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;
}
