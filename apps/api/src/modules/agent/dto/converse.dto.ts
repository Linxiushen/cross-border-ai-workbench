import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class AttachmentDto {
  @IsString()
  assetId!: string;

  @IsString()
  cdnUrl!: string;

  @IsString()
  mimeType!: string;
}

export class ConverseDto {
  @IsOptional()
  @IsString()
  conversationId?: string;

  @IsString()
  text!: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttachmentDto)
  attachments?: AttachmentDto[];
}
