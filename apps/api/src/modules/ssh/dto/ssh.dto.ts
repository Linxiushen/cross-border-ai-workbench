import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateSshHostDto {
  @IsString() @MaxLength(60)
  alias!: string;

  @IsString() @MaxLength(255)
  host!: string;

  @IsOptional() @IsInt() @Min(1) @Max(65535)
  port?: number;

  @IsString() @MaxLength(120)
  username!: string;

  @IsIn(['password', 'key'])
  authType!: string;

  /** 口令 或 私钥内容（明文传入，落库前加密） */
  @IsString() @MaxLength(20000)
  secret!: string;

  @IsOptional() @IsString() @MaxLength(500)
  passphrase?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;
}

export class UpdateSshHostDto {
  @IsOptional() @IsString() @MaxLength(60)
  alias?: string;

  @IsOptional() @IsString() @MaxLength(255)
  host?: string;

  @IsOptional() @IsInt() @Min(1) @Max(65535)
  port?: number;

  @IsOptional() @IsString() @MaxLength(120)
  username?: string;

  @IsOptional() @IsIn(['password', 'key'])
  authType?: string;

  @IsOptional() @IsString() @MaxLength(20000)
  secret?: string;

  @IsOptional() @IsString() @MaxLength(500)
  passphrase?: string;

  @IsOptional() @IsBoolean()
  enabled?: boolean;
}
