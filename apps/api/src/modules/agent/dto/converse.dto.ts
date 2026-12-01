import { ArrayMaxSize, ArrayUnique, IsArray, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class AttachmentDto {
  @IsString()
  @IsUUID()
  assetId!: string;

  @IsString()
  @MaxLength(2048)
  cdnUrl!: string;

  @IsString()
  @MaxLength(128)
  mimeType!: string;
}

export class ConverseDto {
  @IsOptional() @IsUUID()
  taskId?: string;

  @IsOptional() @IsString() @MaxLength(64)
  profileId?: string;

  @IsOptional() @IsArray() @ArrayMaxSize(4) @ArrayUnique() @IsString({ each: true }) @MaxLength(80, { each: true })
  // Keep malformed objects visible to validation instead of coercing them to [].
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  skillKeys?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @IsUUID()
  connectionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  modelId?: string;

  @IsOptional()
  @IsString()
  @IsUUID()
  conversationId?: string;

  @IsString()
  text!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ArrayUnique((attachment: AttachmentDto) => attachment?.assetId)
  @ValidateNested({ each: true })
  @Type(() => AttachmentDto)
  attachments?: AttachmentDto[];
}
