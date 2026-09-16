import { IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

// 图片/视频 + 文档(PDF/CSV/TXT/MD/JSON/HTML/TSV)—— 文档会被 agent 抽取正文注入对话
const ALLOWED_MIME =
  /^(image\/(jpeg|png|webp|gif)|video\/mp4|text\/(plain|csv|markdown|html|tab-separated-values)|application\/(pdf|csv|json|vnd\.ms-excel|octet-stream))$/;

export class PresignUploadDto {
  @IsString()
  filename!: string;

  @IsString()
  @Matches(ALLOWED_MIME, { message: 'mimeType 不支持。允许: 图片(jpeg/png/webp/gif)、video/mp4、文档(pdf/csv/txt/md/json/html)' })
  mimeType!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50 * 1024 * 1024)
  sizeBytes?: number;
}

export class ConfirmUploadDto {
  @IsString()
  assetId!: string;
}
