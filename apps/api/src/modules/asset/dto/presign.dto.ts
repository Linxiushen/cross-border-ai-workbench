import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { MAX_UPLOAD_BYTES } from '../upload-limits';

export class PresignUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename!: string;

  @IsString()
  @MaxLength(255)
  mimeType!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_UPLOAD_BYTES)
  sizeBytes?: number;
}

export class ConfirmUploadDto {
  @IsUUID()
  assetId!: string;
}
