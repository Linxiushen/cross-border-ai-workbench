import { Injectable, Logger } from '@nestjs/common';
import {
  FeatureCode,
  GenerateRequest,
  GenerateResult,
  ImageGenerationProvider,
  ProviderCapabilities,
} from './image-provider.interface';

/**
 * RoutingImageProvider — 路由器 / 复合 provider
 *
 * 按 feature_code 把请求分发到不同的真实 provider：
 *   - 通用文生图 / 白底 / 场景  → Flux
 *   - 模特换脸 / 试穿 / 复杂工作流 → ComfyUI
 *   - 任何 provider 都不支持的 → Mock (fallback)
 *
 * 这是生产环境的推荐配置：让贵但万能的 ComfyUI 只跑必要的复杂任务，便宜快的 Flux 跑大头。
 */
@Injectable()
export class RoutingImageProvider implements ImageGenerationProvider {
  readonly name = 'routing';
  readonly capabilities: ProviderCapabilities;
  private readonly logger = new Logger(RoutingImageProvider.name);
  /** 按优先级排列的 provider 列表 */
  private readonly providers: ImageGenerationProvider[];

  constructor(providers: ImageGenerationProvider[]) {
    this.providers = providers;
    const allFeatures = new Set<FeatureCode>();
    let maxConc = 0;
    for (const p of providers) {
      p.capabilities.features.forEach((f) => allFeatures.add(f));
      maxConc = Math.max(maxConc, p.capabilities.maxConcurrency);
    }
    this.capabilities = {
      features: Array.from(allFeatures),
      maxConcurrency: maxConc,
      qualities: ['1k', '2k', '4k'],
    };
    this.logger.log(`Routing: ${providers.map((p) => p.name).join(' → ')}`);
  }

  estimateSeconds(code: FeatureCode): number {
    return this.pick(code).estimateSeconds(code);
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const provider = this.pick(req.featureCode);
    this.logger.log(`Routing ${req.featureCode} → ${provider.name}`);
    return provider.generate(req);
  }

  async healthCheck() {
    const results = await Promise.all(
      this.providers.map(async (p) => ({ name: p.name, ...(await (p.healthCheck?.() ?? Promise.resolve({ ok: true }))) })),
    );
    const ok = results.some((r) => r.ok);
    return { ok, detail: results.map((r) => `${r.name}:${r.ok ? 'ok' : 'fail'}`).join(' · ') };
  }

  private pick(code: FeatureCode): ImageGenerationProvider {
    for (const p of this.providers) {
      if (p.capabilities.features.includes(code)) return p;
    }
    // 不可达：mock 兜底（如果列表里有 mock）
    return this.providers[this.providers.length - 1];
  }
}
