import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  FeatureCode,
  GenerateRequest,
  GenerateResult,
  ImageGenerationProvider,
  ProviderCapabilities,
} from './image-provider.interface';

/**
 * ComfyUIProvider — 对接自部署的 ComfyUI 服务（最强大的开源图像 pipeline）
 *
 * 适合复杂工作流：
 *   - AI 模特换脸 (v01)        → workflow 用 IPAdapter + FaceID + Inpaint
 *   - 平铺试穿 (v06)           → IDM-VTON / CatVTON workflow
 *   - 商品替换 (v04)           → SAM segment + inpaint
 *   - 场景裂变 (v09)           → ControlNet depth + style transfer
 *
 * 每个 feature 对应一个 workflow.json 文件（这里只放 v03_compose_white_bg 的简单 demo），
 * 实际生产请把 ComfyUI 导出的 workflow 放到 workflows/ 下，按 feature_code 命名。
 *
 * 接入需要的环境变量：
 *   COMFYUI_URL=http://gpu-server:8188     # ComfyUI 暴露的 HTTP API
 *   COMFYUI_WORKFLOWS_DIR=/path/to/workflows  # 包含 v01_ai_model.json 等
 *
 * ComfyUI HTTP API 协议：
 *   POST /prompt           → { prompt_id }
 *   GET  /history/:id      → 完成后包含 outputs
 *   GET  /view?filename=   → 拉图
 */
@Injectable()
export class ComfyUIImageProvider implements ImageGenerationProvider {
  readonly name = 'comfyui';
  readonly capabilities: ProviderCapabilities = {
    features: [
      'v01_ai_model', 'v02_mannequin', 'v04_product_swap', 'v05_model_scene_swap',
      'v06_flat_tryon', 'v07_kids_model', 'v08_inpaint', 'v09_scene_variant',
      'v03_compose_white_bg', 'v03_compose_scene', 'v03_compose_a_plus',
    ],
    maxConcurrency: 4,
    supportsLoRA: true,
    qualities: ['1k', '2k', '4k'],
  };
  private readonly logger = new Logger(ComfyUIImageProvider.name);
  private readonly url: string;

  constructor() {
    this.url = process.env.COMFYUI_URL ?? 'http://localhost:8188';
  }

  async healthCheck() {
    try {
      const r = await fetch(`${this.url}/system_stats`, { signal: AbortSignal.timeout(3000) });
      return { ok: r.ok, detail: r.ok ? this.url : `unreachable ${this.url}` };
    } catch (e: any) {
      return { ok: false, detail: e.message };
    }
  }

  estimateSeconds(code: FeatureCode): number {
    if (code === 'v01_ai_model' || code === 'v06_flat_tryon') return 35;
    if (code.startsWith('v12')) return 120;
    return 20;
  }

  async generate(req: GenerateRequest): Promise<GenerateResult> {
    const workflow = await this.loadWorkflow(req.featureCode, req);
    const clientId = randomUUID();

    // 1) submit prompt
    const postRes = await fetch(`${this.url}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    });
    if (!postRes.ok) throw new Error(`ComfyUI prompt failed: ${await postRes.text()}`);
    const { prompt_id } = (await postRes.json()) as { prompt_id: string };

    // 2) 轮询 history（最多 5 分钟）
    const start = Date.now();
    let outputs: any[] = [];
    while (Date.now() - start < 300_000) {
      await new Promise((r) => setTimeout(r, 1500));
      const hist = await fetch(`${this.url}/history/${prompt_id}`).then((r) => r.json());
      const node = hist[prompt_id];
      if (node?.status?.completed) {
        // 收集所有 SaveImage 节点的输出
        for (const nodeId of Object.keys(node.outputs ?? {})) {
          const imgs = node.outputs[nodeId].images ?? [];
          for (const img of imgs) {
            const url = `${this.url}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder ?? '')}&type=${img.type ?? 'output'}`;
            outputs.push({
              url,
              width: req.inputs.quality === '4k' ? 4096 : req.inputs.quality === '2k' ? 2048 : 1024,
              height: req.inputs.quality === '4k' ? 4096 : req.inputs.quality === '2k' ? 2048 : 1024,
              mimeType: 'image/png',
              metadata: { provider: this.name, prompt_id, node: nodeId, filename: img.filename },
            });
          }
        }
        break;
      }
      if (node?.status?.status_str === 'error') {
        throw new Error(`ComfyUI workflow error: ${JSON.stringify(node.status)}`);
      }
    }

    if (outputs.length === 0) throw new Error('ComfyUI timed out (5 min)');

    return {
      outputs,
      modelInfo: { provider: this.name, model: 'comfyui-workflow', seed: req.inputs.seed },
    };
  }

  /**
   * 加载 workflow。生产里应该读 workflows/{feature_code}.json（ComfyUI 导出格式），
   * 然后把 prompt / source_image_url / seed 等值注入到对应节点。
   *
   * 这里 demo：硬编码一个最简文生图 workflow（仅供 healthCheck 跑通，不出真实图）。
   */
  private async loadWorkflow(featureCode: FeatureCode, req: GenerateRequest): Promise<any> {
    // TODO(prod): 把 workflows/{featureCode}.json 用 fs.readFile 加载，再 deep-merge 注入参数
    return {
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: 'sd_xl_base_1.0.safetensors' },
      },
      '2': {
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['1', 1], text: req.inputs.prompt ?? 'product on white background' },
      },
      '3': {
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['1', 1], text: req.inputs.negativePrompt ?? 'low quality, blurry' },
      },
      '4': {
        class_type: 'EmptyLatentImage',
        inputs: { width: 1024, height: 1024, batch_size: req.inputs.count ?? 1 },
      },
      '5': {
        class_type: 'KSampler',
        inputs: {
          model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0],
          seed: req.inputs.seed ?? Math.floor(Math.random() * 1e9),
          steps: 25, cfg: 7, sampler_name: 'euler_a', scheduler: 'normal', denoise: 1.0,
        },
      },
      '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
      '7': { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'neptune_' + featureCode } },
    };
  }
}
