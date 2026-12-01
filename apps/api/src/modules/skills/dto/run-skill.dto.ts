import { IsObject, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class SkillReadinessQueryDto {
  @IsOptional() @IsUUID()
  connectionId?: string;
  @IsOptional() @IsString() @MaxLength(256)
  modelId?: string;
}

export class RunSkillDto extends SkillReadinessQueryDto {
  @IsOptional() @IsString() @MaxLength(64)
  profileId?: string;
  @IsOptional() @IsString() @MaxLength(20000)
  input?: string;
  @IsOptional() @IsObject()
  inputs?: Record<string, unknown>;
}
