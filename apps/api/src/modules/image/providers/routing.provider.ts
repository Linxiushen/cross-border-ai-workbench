import { Injectable, Logger, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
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
 *   - 无可用供应商时明确失败；生产路由不返回演示占位图。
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
    let maxConc = Infinity;
    for (const p of providers) {
      p.capabilities.features.forEach((f) => allFeatures.add(f));
      if (p.name !== 'mock') maxConc = Math.min(maxConc, p.capabilities.maxConcurrency);
    }
    this.capabilities = {
      features: Array.from(allFeatures),
      // The queue is shared; any selected candidate must stay within its cap.
      maxConcurrency: Number.isFinite(maxConc) ? maxConc : 1,
      qualities: ['1k', '2k', '4k'],
    };
    this.logger.log(`Routing: ${providers.map((p) => p.name).join(' → ')}`);
  }

  estimateSeconds(code: FeatureCode): number {
    return this.pick(code).estimateSeconds(code);
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const provider = await this.pickAvailable(req);
    await provider.validateRequest?.(req);
    this.logger.log(`Routing ${req.featureCode} → ${provider.name}`);
    // Select only before submission. Once a vendor was called, any failure is
    // returned unchanged: never purchase a second generation from another one.
    return provider.generate(req);
  }

  async validateRequest(req: GenerateRequest) {
    const provider = await this.pickAvailable(req);
    await provider.validateRequest?.(req);
  }

  async healthCheck() {
    const results = await Promise.all(
      this.providers.filter((p) => p.name !== 'mock').map(async (p) => ({ name: p.name, ...(await (p.healthCheck?.() ?? Promise.resolve({ ok: true }))) })),
    );
    const ok = results.some((r) => r.ok);
    return { ok, detail: results.map((r) => `${r.name}:${r.ok ? 'ok' : 'fail'}`).join(' · ') };
  }

  private pick(code: FeatureCode): ImageGenerationProvider {
    for (const p of this.providers) {
      if (p.name !== 'mock' && p.capabilities.features.includes(code)) return p;
    }
    throw new BadRequestException(`当前图片路由不支持 ${code}`);
  }

  private async pickAvailable(req: GenerateRequest): Promise<ImageGenerationProvider> {
    const matching = this.providers.filter((provider) => provider.capabilities.features.includes(req.featureCode));
    if (matching.length && matching.every((provider) => provider.name === 'mock')) throw new BadRequestException('真实路由不允许使用演示占位图');
    let candidates = matching.filter((provider) => provider.name !== 'mock');
    if (req.providerTaskId) {
      if (!req.providerName || req.providerName === this.name) throw new BadRequestException('恢复任务必须明确原供应商，禁止重新分配已有任务 ID');
      candidates = candidates.filter((provider) => provider.name === req.providerName);
      if (!candidates.length) throw new ServiceUnavailableException('原任务供应商不在当前路由中，未重新提交生成');
    }
    if (!matching.length) throw new BadRequestException(`当前图片路由不支持 ${req.featureCode}`);
    for (const provider of candidates) {
      try {
        const health = await provider.healthCheck?.();
        if (!health || health.ok) return provider;
      } catch {
        // An unavailable service is skipped only before any generation POST.
      }
    }
    throw new ServiceUnavailableException(req.providerTaskId ? '原任务供应商尚未配置或不可用，未重新提交生成' : '该图片能力尚无已配置且可用的真实供应商');
  }
}
