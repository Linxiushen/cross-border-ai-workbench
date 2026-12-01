import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { InformationKind } from './feed-parser';

export class PreviewInformationDto {
  @IsString() @MinLength(8) @MaxLength(2000) url!: string;
  @IsIn(['feed', 'video', 'audio', 'link']) kind!: InformationKind;
}
export class CreateInformationDto extends PreviewInformationDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() inOpening?: boolean;
}
export class UpdateInformationDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() inOpening?: boolean;
}
