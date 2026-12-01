/**
 * 图像生成 Provider 抽象接口。
 * 业务层只依赖此接口；后续接入真实模型（Flux Pro / SD3 / ComfyUI / RunPod 等）
 * 只需实现一个新的 Provider 并在 ImageModule 中切换 IMAGE_PROVIDER 环境变量。
 */

export type FeatureCode =
  | 'v01_ai_model'
  | 'v02_mannequin'
  | 'v03_compose_white_bg'
  | 'v03_compose_scene'
  | 'v03_compose_a_plus'
  | 'v04_product_swap'
  | 'v05_model_scene_swap'
  | 'v06_flat_tryon'
  | 'v07_kids_model'
  | 'v08_inpaint'
  | 'v09_scene_variant'
  | 'v10_pattern_gen'
  | 'v11_text_to_image'
  | 'v12_video_5s'
  | 'v12_video_15s';

export interface ImageGenInputs {
  sourceImageUrls?: string[];
  prompt?: string;
  negativePrompt?: string;
  market?: 'us' | 'eu' | 'east_asia' | 'sea' | 'sa' | 'africa';
  count?: number;
  quality?: '1k' | '2k' | '4k';
  seed?: number;
  templateId?: string;
  extras?: Record<string, unknown>;
}

export interface GeneratedOutput {
  url: string;
  width: number;
  height: number;
  mimeType: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export interface GenerateRequest {
  jobId: string;
  featureCode: FeatureCode;
  inputs: ImageGenInputs;
  /** Durable provider handle: reconciliation must query, never submit again. */
  providerTaskId?: string;
  /** The provider that issued providerTaskId; a router must not reassign it. */
  providerName?: string;
  onSubmitted?: (id: string, provider: string) => Promise<void>;
  signal?: AbortSignal;
}

export interface GenerateResult {
  outputs: GeneratedOutput[];
  modelInfo: {
    provider: string;
    model: string;
    seed?: number;
  };
}

export interface ProviderCapabilities {
  /** 该 provider 支持的 feature_code 集合（不在内的 feature 会回退到 fallback provider） */
  features: FeatureCode[];
  /** 最大并发任务 */
  maxConcurrency: number;
  /** 是否支持 base 模型 + LoRA */
  supportsLoRA?: boolean;
  /** 支持的 quality 等级 */
  qualities?: Array<'1k' | '2k' | '4k'>;
}

export interface ImageGenerationProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  /** 同步阻塞实现；真实 Provider 可以走异步轮询，在内部处理 */
  generate(req: GenerateRequest): Promise<GenerateResult>;
  /** 估算耗时（秒），用于排队提示 */
  estimateSeconds(featureCode: FeatureCode): number;
  validateRequest?(req: GenerateRequest): void | Promise<void>;
  /** 启动时检查依赖（API key 是否设置 / 服务是否可达） */
  healthCheck?(): Promise<{ ok: boolean; detail?: string }>;
}

export const IMAGE_PROVIDER = Symbol('IMAGE_PROVIDER');

/** Only a verified vendor terminal failure permits releasing the reservation
 * after a generation POST. Timeouts/network errors are deliberately untagged. */
export class ImageProviderTerminalError extends Error {
  readonly code = 'PROVIDER_TASK_FAILED';
}
