import { Injectable, Logger } from '@nestjs/common';
import {
  FeatureCode,
  GenerateRequest,
  GenerateResult,
  ImageGenerationProvider,
} from './image-provider.interface';

const PLACEHOLDER_BASE = 'https://picsum.photos/seed';

const ESTIMATE_SECONDS: Record<string, number> = {
  v01_ai_model: 25,
  v02_mannequin: 20,
  v03_compose_white_bg: 10,
  v03_compose_scene: 15,
  v03_compose_a_plus: 18,
  v04_product_swap: 12,
  v05_model_scene_swap: 30,
  v06_flat_tryon: 22,
  v07_kids_model: 25,
  v08_inpaint: 8,
  v09_scene_variant: 12,
  v10_pattern_gen: 15,
  v11_text_to_image: 8,
  v12_video_5s: 90,
  v12_video_15s: 240,
};

@Injectable()
export class MockImageProvider implements ImageGenerationProvider {
  readonly name = 'mock';
  readonly capabilities = {
    features: [
      'v01_ai_model', 'v02_mannequin', 'v03_compose_white_bg', 'v03_compose_scene',
      'v03_compose_a_plus', 'v04_product_swap', 'v05_model_scene_swap', 'v06_flat_tryon',
      'v07_kids_model', 'v08_inpaint', 'v09_scene_variant', 'v10_pattern_gen',
      'v11_text_to_image', 'v12_video_5s', 'v12_video_15s',
    ] as FeatureCode[],
    maxConcurrency: 100,
    qualities: ['1k', '2k', '4k'] as Array<'1k' | '2k' | '4k'>,
  };
  private readonly logger = new Logger(MockImageProvider.name);

  async healthCheck() {
    return { ok: true, detail: 'mock always healthy' };
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const isVideo = req.featureCode.startsWith('v12');
    const count = req.inputs.count ?? (req.featureCode === 'v01_ai_model' ? 4 : 1);
    const dims = this.resolveDimensions(req.inputs.quality ?? '1k', isVideo);
    const simulatedMs = Math.min(ESTIMATE_SECONDS[req.featureCode] ?? 10, 5) * 1000;

    this.logger.log(`[mock] generating ${count}× for ${req.featureCode} (job ${req.jobId})`);
    await new Promise((r) => setTimeout(r, simulatedMs));

    const outputs = Array.from({ length: count }).map((_, i) => ({
      url: `${PLACEHOLDER_BASE}/${req.jobId}-${i}/${dims.width}/${dims.height}`,
      width: dims.width,
      height: dims.height,
      mimeType: isVideo ? 'video/mp4' : 'image/jpeg',
      durationMs: isVideo ? (req.featureCode === 'v12_video_5s' ? 5000 : 15000) : undefined,
      metadata: { mock: true, prompt: req.inputs.prompt, seed: req.inputs.seed },
    }));

    return {
      outputs,
      modelInfo: { provider: this.name, model: 'placeholder-v1', seed: req.inputs.seed },
    };
  }

  estimateSeconds(featureCode: FeatureCode): number {
    return ESTIMATE_SECONDS[featureCode] ?? 15;
  }

  private resolveDimensions(quality: string, isVideo: boolean) {
    if (isVideo) return { width: 1080, height: 1920 };
    switch (quality) {
      case '4k': return { width: 4096, height: 4096 };
      case '2k': return { width: 2048, height: 2048 };
      default:   return { width: 1024, height: 1024 };
    }
  }
}
