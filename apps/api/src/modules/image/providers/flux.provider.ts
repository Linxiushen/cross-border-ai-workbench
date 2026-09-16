import { Injectable, Logger } from '@nestjs/common';
import {
  FeatureCode,
  GenerateRequest,
  GenerateResult,
  ImageGenerationProvider,
  ProviderCapabilities,
} from './image-provider.interface';

/**
 * FluxProvider — 接 Black Forest Labs / Replicate / Together AI 上托管的 Flux 模型
 *
 * 适合：通用文生图、商品白底图、场景图、A+ 卖点图
 * 不适合（需要 LoRA 或 ControlNet）：AI 模特换脸 / 试穿 / 童装等需要严格保留某些区域的能力
 * 这些 feature_code 会被路由器分发到 ComfyUI 或专门的服务
 *
 * 接入需要的环境变量：
 *   FLUX_API_URL=https://api.bfl.ml/v1   或   https://api.replicate.com/v1
 *   FLUX_API_KEY=...
 *   FLUX_MODEL=flux-pro-1.1              或   flux-dev
 *
 * 实现说明：当前是异步任务模型（创建任务 → 轮询完成 → 拿 URL）。
 * 见 https://docs.bfl.ml/quickstart/flux-1 / https://replicate.com/docs/reference/http
 */
@Injectable()
export class FluxImageProvider implements ImageGenerationProvider {
  readonly name = 'flux';
  readonly capabilities: ProviderCapabilities = {
    features: [
      'v03_compose_white_bg',
      'v03_compose_scene',
      'v03_compose_a_plus',
      'v10_pattern_gen',
      'v11_text_to_image',
    ],
    maxConcurrency: 8,
    qualities: ['1k', '2k'],
  };
  private readonly logger = new Logger(FluxImageProvider.name);
  private readonly apiUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor() {
    this.apiUrl = process.env.FLUX_API_URL ?? 'https://api.bfl.ml/v1';
    this.apiKey = process.env.FLUX_API_KEY ?? '';
    this.model = process.env.FLUX_MODEL ?? 'flux-pro-1.1';
  }

  async healthCheck() {
    if (!this.apiKey) return { ok: false, detail: 'FLUX_API_KEY missing' };
    return { ok: true, detail: `${this.model} via ${this.apiUrl}` };
  }

  estimateSeconds(_code: FeatureCode): number {
    return 18;
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    if (!this.apiKey) throw new Error('FLUX_API_KEY not configured');

    const prompt = this.buildPrompt(req);
    const dims = this.dims(req.inputs.quality);
    const count = req.inputs.count ?? 1;

    const outputs: any[] = [];
    for (let i = 0; i < count; i++) {
      // 1) 创建任务
      const taskRes = await fetch(`${this.apiUrl}/${this.model}`, {
        method: 'POST',
        headers: { 'X-Key': this.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          width: dims.width,
          height: dims.height,
          steps: 28,
          guidance: 3.5,
          seed: (req.inputs.seed ?? Math.floor(Math.random() * 1e9)) + i,
          output_format: 'jpeg',
          safety_tolerance: 2,
        }),
      });
      if (!taskRes.ok) throw new Error(`Flux task create failed: ${await taskRes.text()}`);
      const { id } = await taskRes.json() as { id: string };

      // 2) 轮询结果（最多 90s）
      const start = Date.now();
      let imageUrl: string | null = null;
      while (Date.now() - start < 90_000) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await fetch(`${this.apiUrl}/get_result?id=${id}`, {
          headers: { 'X-Key': this.apiKey },
        });
        const data = await poll.json() as any;
        if (data.status === 'Ready') {
          imageUrl = data.result?.sample as string;
          break;
        }
        if (data.status === 'Error') throw new Error(`Flux task error: ${data.result}`);
      }
      if (!imageUrl) throw new Error('Flux task timeout');

      outputs.push({
        url: imageUrl,
        width: dims.width,
        height: dims.height,
        mimeType: 'image/jpeg',
        metadata: { provider: this.name, model: this.model, prompt, seed: req.inputs.seed },
      });
    }

    return {
      outputs,
      modelInfo: { provider: this.name, model: this.model, seed: req.inputs.seed },
    };
  }

  private buildPrompt(req: GenerateRequest): string {
    const base = req.inputs.prompt ?? '';
    switch (req.featureCode) {
      case 'v03_compose_white_bg':
        return `${base}, pure white background, professional product photography, studio lighting, sharp focus, e-commerce style, no shadow`;
      case 'v03_compose_scene':
        return `${base}, lifestyle product photography, natural setting, soft natural light, professional`;
      case 'v03_compose_a_plus':
        return `${base}, product feature highlight, infographic-style composition, callouts, e-commerce A+ content`;
      case 'v10_pattern_gen':
        return `${base}, seamless pattern, textile print design, repeating motif`;
      default:
        return base;
    }
  }

  private dims(quality?: string) {
    switch (quality) {
      case '2k': return { width: 2048, height: 2048 };
      default:   return { width: 1024, height: 1024 };
    }
  }
}
