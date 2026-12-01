import { ArrayMaxSize, ArrayUnique, IsArray, IsDefined, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

export class CreateWorkstationProjectDto {
  @IsString() @MinLength(1) @MaxLength(160) name!: string;
  @IsOptional() @IsString() @MaxLength(160) sku?: string;
  @IsOptional() @IsString() @MaxLength(160) brand?: string;
  @IsOptional() @IsString() @MaxLength(80) marketplace?: string;
  @IsOptional() @IsString() @MaxLength(80) language?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(24000) facts?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(40) @ArrayUnique() @IsUUID('all', { each: true }) sourceAssetIds?: string[];
}

export class VersionDto {
  @IsInt() @Min(1) expectedVersion!: number;
}

export class UpdateWorkstationProjectDto extends VersionDto {
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(160) name?: string;
  @IsOptional() @IsString() @MaxLength(160) sku?: string;
  @IsOptional() @IsString() @MaxLength(160) brand?: string;
  @IsOptional() @IsString() @MaxLength(80) marketplace?: string;
  @IsOptional() @IsString() @MaxLength(80) language?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(24000) facts?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(40) @ArrayUnique() @IsUUID('all', { each: true }) sourceAssetIds?: string[];
}

export class CreateWorkstationTaskDto {
  @IsString() @MinLength(1) @MaxLength(160) title!: string;
  @IsString() @MinLength(1) @MaxLength(12000) goal!: string;
  @IsIn(['product-suite', 'listing-optimization', 'operations-report', 'custom']) templateKey!: string;
  @IsIn(['plan', 'execute']) mode!: string;
}

export class UpdateWorkstationTaskDto extends VersionDto {
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(160) title?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(12000) goal?: string;
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MinLength(1) @MaxLength(16000) plan?: string;
}

export class CreateWorkstationArtifactDto extends VersionDto {
  @IsString() @MinLength(1) @MaxLength(160) title!: string;
  @IsIn(['markdown', 'json', 'canvas', 'image']) kind!: string;
  @IsDefined() content!: unknown;
  @ValidateIf((_object, value) => value !== undefined) @IsArray() @ArrayMaxSize(40) @ArrayUnique() @IsUUID('all', { each: true }) sourceAssetIds?: string[];
  @IsOptional() @IsUUID() artifactKey?: string;
  @IsOptional() @IsInt() @Min(1) baseVersion?: number;
}

export class ReviewWorkstationArtifactDto extends VersionDto {
  @IsIn(['approved', 'changes_requested']) decision!: string;
  @IsOptional() @IsString() @MaxLength(4000) note?: string;
}
