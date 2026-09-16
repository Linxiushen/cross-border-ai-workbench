import { Module, Logger } from '@nestjs/common';
import { ImageController } from './image.controller';
import { ImageService } from './image.service';
import { ImageExecutor } from './image.worker';
import { BillingModule } from '../billing/billing.module';
import { IMAGE_PROVIDER, ImageGenerationProvider } from './providers/image-provider.interface';
import { MockImageProvider } from './providers/mock-image.provider';
import { FluxImageProvider } from './providers/flux.provider';
import { ComfyUIImageProvider } from './providers/comfyui.provider';
import { KieAIImageProvider } from './providers/kie-ai.provider';
import { DashScopeImageProvider } from './providers/dashscope.provider';
import { RoutingImageProvider } from './providers/routing.provider';

@Module({
  imports: [BillingModule],
  controllers: [ImageController],
  exports: [ImageService],
  providers: [
    ImageService,
    ImageExecutor,
    MockImageProvider,
    FluxImageProvider,
    ComfyUIImageProvider,
    KieAIImageProvider,
    DashScopeImageProvider,
    {
      provide: IMAGE_PROVIDER,
      useFactory: (
        mock: MockImageProvider,
        flux: FluxImageProvider,
        comfyui: ComfyUIImageProvider,
        kie: KieAIImageProvider,
        dashscope: DashScopeImageProvider,
      ): ImageGenerationProvider => {
        const choice = process.env.IMAGE_PROVIDER || 'mock';
        Logger.log(`Image provider: ${choice}`, 'ImageModule');
        switch (choice) {
          case 'mock':    return mock;
          case 'flux':    return flux;
          case 'comfyui': return comfyui;
          case 'kie-ai':
          case 'kie':     return kie;
          // 通义万相 Wanx —— 与 Qwen / 联网搜索共用 DASHSCOPE_API_KEY（图 + 视频）
          case 'dashscope':
          case 'wanx':    return dashscope;
          /**
           * 生产推荐:routing 模式。优先级 DashScope(万相图+视频,与主力 LLM 同 key)
           *                       → Kie.ai(聚合) → ComfyUI → Flux → Mock(兜底)
           * 路由器按 feature_code 自动选最合适的实际 provider。
           */
          case 'routing': return new RoutingImageProvider([dashscope, kie, comfyui, flux, mock]);
          default:
            Logger.warn(`Unknown IMAGE_PROVIDER=${choice}, falling back to mock`, 'ImageModule');
            return mock;
        }
      },
      inject: [MockImageProvider, FluxImageProvider, ComfyUIImageProvider, KieAIImageProvider, DashScopeImageProvider],
    },
  ],
})
export class ImageModule {}
