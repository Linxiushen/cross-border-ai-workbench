import { IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { FeatureCode } from '../providers/image-provider.interface';

const FEATURE_CODES: FeatureCode[] = [
  'v01_ai_model', 'v02_mannequin',
  'v03_compose_white_bg', 'v03_compose_scene', 'v03_compose_a_plus',
  'v04_product_swap', 'v05_model_scene_swap', 'v06_flat_tryon', 'v07_kids_model',
  'v08_inpaint', 'v09_scene_variant', 'v10_pattern_gen', 'v11_text_to_image',
  'v12_video_5s', 'v12_video_15s',
];

export class CreateImageJobDto {
  @IsOptional()
  @IsUUID()
  taskId?: string;
  @IsString()
  @IsIn(FEATURE_CODES)
  featureCode!: FeatureCode;

  @IsOptional()
  @IsString()
  templateId?: string;

  @IsObject()
  inputs!: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  count?: number;
}
