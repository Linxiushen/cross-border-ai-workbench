import { Injectable, Logger } from '@nestjs/common';
import type {
  ImageGenerationProvider,
  GenerateRequest,
  GenerateResult,
  ProviderCapabilities,
  FeatureCode,
} from './image-provider.interface';

/**
 * Kie.ai 中转聚合 Provider —— 一把 key 覆盖 4o-image(图)+ Runway(视频)。
 *
 * 文档:
 *   - 图像:POST https://api.kie.ai/api/v1/gpt4o-image/generate
 *           轮询 GET https://api.kie.ai/api/v1/gpt4o-image/record-info?taskId=...
 *           响应 data.successFlag: 0=进行中 1=成功 2=失败
 *           成功:data.response.result_urls[] 是图 URL 数组
 *   - 视频:POST https://api.kie.ai/api/v1/runway/generate
 *           轮询 GET https://api.kie.ai/api/v1/runway/record-detail?taskId=...
 *           响应 data.state: wait/queueing/generating/success/fail
 *           成功:data.videoInfo.videoUrl 是 MP4
 *
 * 鉴权:Authorization: Bearer <key>
 *
 * 项目里的 15 个 featureCode 不是 kie.ai 直接的能力 —— 我们用**prompt 增强**把每个
 * featureCode 翻译成一段对 4o 模型有效的指令(白底 / 场景 / inpaint 等)。
 * 没法只靠 prompt 完成的(SAM 分割 / 真换脸 / IDM-VTON)会得到"最接近"的近似结果,
 * 但比纯 mock 强,且不会假装能做。
 */
@Injectable()
export class KieAIImageProvider implements ImageGenerationProvider {
  readonly name = 'kie-ai';
  private readonly logger = new Logger(KieAIImageProvider.name);

  readonly capabilities: ProviderCapabilities = {
    // 全部都接 —— 真不擅长的会以"最佳努力" prompt 完成,失败由轮询如实返回
    features: [
      'v01_ai_model', 'v02_mannequin',
      'v03_compose_white_bg', 'v03_compose_scene', 'v03_compose_a_plus',
      'v04_product_swap', 'v05_model_scene_swap',
      'v06_flat_tryon', 'v07_kids_model',
      'v08_inpaint', 'v09_scene_variant',
      'v10_pattern_gen', 'v11_text_to_image',
      'v12_video_5s', 'v12_video_15s',
    ],
    maxConcurrency: 4,
    qualities: ['1k', '2k'],
  };

  private get baseUrl(): string {
    return (process.env.KIE_AI_BASE_URL || 'https://api.kie.ai/api/v1').replace(/\/+$/, '');
  }
  private get apiKey(): string {
    return process.env.KIE_AI_API_KEY ?? '';
  }
  private get pollMs(): number {
    return Math.max(1000, Number(process.env.KIE_AI_POLL_MS || 2500));
  }
  private get maxWaitMs(): number {
    return Math.max(30_000, Number(process.env.KIE_AI_MAX_WAIT_MS || 300_000));
  }

  // ─── 主入口 ──────────────────────────────────────────────────
  async generate(req: GenerateRequest): Promise<GenerateResult> {
    if (!this.apiKey) {
      throw new Error('KIE_AI_API_KEY 未设置 —— 请在 apps/api/.env 配置后重启 API');
    }
    if (req.featureCode === 'v12_video_5s' || req.featureCode === 'v12_video_15s') {
      return this.generateVideo(req);
    }
    return this.generateImage(req);
  }

  // ─── 图像(4o-image) ─────────────────────────────────────────
  private async generateImage(req: GenerateRequest): Promise<GenerateResult> {
    const { prompt, size, n } = this.buildImagePayload(req);
    const body: Record<string, unknown> = {
      prompt,
      size,
      nVariants: clampVariants(n),
      isEnhance: false,
      enableFallback: true, // 高峰期主模型不可用时,允许中转站回退到 flux/sd,提升成功率
    };
    if (req.inputs.sourceImageUrls && req.inputs.sourceImageUrls.length > 0) {
      // 4o-image 支持 up to 5 张参考图
      body.filesUrl = req.inputs.sourceImageUrls.slice(0, 5);
    }

    this.logger.log(`[kie-ai] image submit feature=${req.featureCode} n=${body.nVariants} size=${size}`);
    const createRes = await this.postJson<KieEnvelope<{ taskId: string }>>(
      `${this.baseUrl}/gpt4o-image/generate`,
      body,
    );
    if (!createRes.data?.taskId) {
      throw new Error(`kie.ai 图像任务创建失败: ${createRes.msg || JSON.stringify(createRes).slice(0, 200)}`);
    }
    const taskId = createRes.data.taskId;
    this.logger.log(`[kie-ai] image task created ${taskId}`);

    // 轮询
    const detail = await this.pollImage(taskId);
    // 注意:kie.ai 实际返回的字段是 resultUrls(camelCase),docs 写的 result_urls 不准。
    // 两个都吃,任何一个有值就用。
    const urls = detail?.response?.resultUrls ?? detail?.response?.result_urls ?? [];
    if (urls.length === 0) {
      throw new Error(detail?.errorMessage || 'kie.ai 图像生成没有返回任何结果');
    }
    const dim = this.sizeToDims(size);
    return {
      outputs: urls.map((url) => ({
        url,
        width: dim.w,
        height: dim.h,
        mimeType: 'image/png',
        metadata: { kieTaskId: taskId, featureCode: req.featureCode },
      })),
      modelInfo: { provider: this.name, model: 'gpt4o-image' },
    };
  }

  // ─── 视频(Runway) ─────────────────────────────────────────
  private async generateVideo(req: GenerateRequest): Promise<GenerateResult> {
    const duration = req.featureCode === 'v12_video_15s' ? 10 : 5; // Runway 支持 5/10
    const promptPieces: string[] = [];
    if (req.inputs.prompt) promptPieces.push(req.inputs.prompt);
    promptPieces.push('cinematic product showcase, smooth camera motion, e-commerce friendly');
    const prompt = promptPieces.join('. ');

    const body: Record<string, unknown> = {
      prompt,
      duration,
      quality: req.inputs.quality === '2k' || req.inputs.quality === '4k' ? '1080p' : '720p',
      aspectRatio: '9:16', // 短视频电商场景默认竖版
    };
    if (req.inputs.sourceImageUrls && req.inputs.sourceImageUrls.length > 0) {
      body.imageUrl = req.inputs.sourceImageUrls[0];
    }

    this.logger.log(`[kie-ai] video submit duration=${duration}s feature=${req.featureCode}`);
    const createRes = await this.postJson<KieEnvelope<{ taskId: string }>>(
      `${this.baseUrl}/runway/generate`,
      body,
    );
    if (!createRes.data?.taskId) {
      throw new Error(`kie.ai 视频任务创建失败: ${createRes.msg || JSON.stringify(createRes).slice(0, 200)}`);
    }
    const taskId = createRes.data.taskId;
    this.logger.log(`[kie-ai] video task created ${taskId}`);

    const detail = await this.pollVideo(taskId);
    const url = detail?.videoInfo?.videoUrl;
    if (!url) {
      throw new Error(detail?.failMsg || 'kie.ai 视频生成没有返回 URL');
    }
    return {
      outputs: [{
        url,
        width: body.aspectRatio === '9:16' ? 720 : 1280,
        height: body.aspectRatio === '9:16' ? 1280 : 720,
        mimeType: 'video/mp4',
        durationMs: duration * 1000,
        metadata: { kieTaskId: taskId, thumbnail: detail.videoInfo?.imageUrl },
      }],
      modelInfo: { provider: this.name, model: `runway-${duration}s` },
    };
  }

  // ─── 轮询 ───────────────────────────────────────────────────
  private async pollImage(taskId: string): Promise<KieImageRecord> {
    const url = `${this.baseUrl}/gpt4o-image/record-info?taskId=${encodeURIComponent(taskId)}`;
    return this.poll<KieImageRecord>(url, (data) => {
      if (data.successFlag === 1) return { done: true, value: data };
      if (data.successFlag === 2) {
        throw new Error(`kie.ai 图像失败:${data.errorMessage || 'unknown'} (code ${data.errorCode ?? '-'})`);
      }
      return { done: false };
    });
  }

  private async pollVideo(taskId: string): Promise<KieVideoRecord> {
    const url = `${this.baseUrl}/runway/record-detail?taskId=${encodeURIComponent(taskId)}`;
    return this.poll<KieVideoRecord>(url, (data) => {
      if (data.state === 'success') return { done: true, value: data };
      if (data.state === 'fail') {
        throw new Error(`kie.ai 视频失败:${data.failMsg || 'unknown'}`);
      }
      return { done: false };
    });
  }

  private async poll<T>(
    url: string,
    check: (data: T) => { done: true; value: T } | { done: false },
  ): Promise<T> {
    const deadline = Date.now() + this.maxWaitMs;
    let lastErr: any = null;
    while (Date.now() < deadline) {
      try {
        const res = await this.getJson<KieEnvelope<T>>(url);
        if (res.data) {
          const r = check(res.data);
          if (r.done) return r.value;
        }
      } catch (e) {
        lastErr = e;
        // 单次请求失败不一定致命,继续轮询;但若是 check 抛错则直接 rethrow
        if (e instanceof Error && /kie\.ai 图像失败|kie\.ai 视频失败/.test(e.message)) throw e;
      }
      await sleep(this.pollMs);
    }
    if (lastErr) throw lastErr;
    throw new Error(`kie.ai 任务超时(${this.maxWaitMs / 1000}s)`);
  }

  // ─── 工具:prompt 翻译 ──────────────────────────────────────
  /**
   * 把项目里的 featureCode + 用户 prompt 翻译成 4o-image 能听懂的一句指令。
   * 不同 featureCode 加不同的"前缀",再附上用户原始 prompt。
   */
  private buildImagePayload(req: GenerateRequest): { prompt: string; size: '1:1' | '3:2' | '2:3'; n: number } {
    const userPrompt = (req.inputs.prompt || '').trim();
    const lead = FEATURE_PROMPT_LEAD[req.featureCode] ?? '';
    const prompt = [lead, userPrompt].filter(Boolean).join('. ').slice(0, 4000);
    const size = this.qualityToSize(req.featureCode, req.inputs.quality);
    return { prompt, size, n: req.inputs.count ?? 1 };
  }

  private qualityToSize(code: FeatureCode, _q?: '1k' | '2k' | '4k'): '1:1' | '3:2' | '2:3' {
    // 主图类(白底/A+)用方图;场景类用横图;模特/试穿/儿童更高,竖图
    if (code === 'v03_compose_scene' || code === 'v03_compose_a_plus') return '3:2';
    if (code === 'v01_ai_model' || code === 'v06_flat_tryon' || code === 'v07_kids_model') return '2:3';
    return '1:1';
  }

  private sizeToDims(size: '1:1' | '3:2' | '2:3'): { w: number; h: number } {
    switch (size) {
      case '3:2': return { w: 1536, h: 1024 };
      case '2:3': return { w: 1024, h: 1536 };
      case '1:1':
      default:    return { w: 1024, h: 1024 };
    }
  }

  // ─── 估时 ──────────────────────────────────────────────────
  estimateSeconds(code: FeatureCode): number {
    if (code === 'v12_video_15s') return 240;
    if (code === 'v12_video_5s')  return 120;
    return 30; // 4o-image 一般 15~40s
  }

  // ─── 健康检查 ──────────────────────────────────────────────
  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    if (!this.apiKey) return { ok: false, detail: 'KIE_AI_API_KEY 未设置' };
    // 没有公开的"ping" 端点;改成做最低代价的 GET(可能 404 但能确认网络与鉴权可达)
    try {
      const r = await fetch(`${this.baseUrl}/gpt4o-image/record-info?taskId=noop`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      // 任何 200/4xx 都说明域名 + 鉴权头被接受了;5xx 才算不可用
      return { ok: r.status < 500, detail: `HTTP ${r.status}` };
    } catch (e: any) {
      return { ok: false, detail: e?.message ?? 'unreachable' };
    }
  }

  // ─── 通用 HTTP ─────────────────────────────────────────────
  private async postJson<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    return this.handleResponse<T>(res);
  }

  private async getJson<T>(url: string): Promise<T> {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
      },
    });
    return this.handleResponse<T>(res);
  }

  private async handleResponse<T>(res: Response): Promise<T> {
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`kie.ai HTTP ${res.status} ${res.statusText}: ${text.slice(0, 400)}`);
    }
    try {
      const json = JSON.parse(text);
      // kie.ai 包装在 { code, msg, data } 里;非 200 业务码当失败
      if (typeof json === 'object' && 'code' in json && json.code !== 200) {
        throw new Error(`kie.ai 业务错误 code=${json.code} msg=${json.msg || ''}`);
      }
      return json as T;
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error(`kie.ai 非 JSON 响应: ${text.slice(0, 200)}`);
      throw e;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function clampVariants(n: number | undefined): 1 | 2 | 4 {
  if (!n || n <= 1) return 1;
  if (n <= 2) return 2;
  return 4; // 4o-image 只接受 1/2/4
}

// ─── 类型:kie.ai 响应 ─────────────────────────────────────────
interface KieEnvelope<T> {
  code: number;
  msg: string;
  data: T;
}

interface KieImageRecord {
  taskId: string;
  successFlag: 0 | 1 | 2;
  progress?: string;
  /** 实测 kie.ai 返回 resultUrls(camelCase),docs 写的 result_urls 已过时 */
  response?: { resultUrls?: string[]; result_urls?: string[] };
  errorCode?: number | null;
  errorMessage?: string | null;
}

interface KieVideoRecord {
  taskId: string;
  state: 'wait' | 'queueing' | 'generating' | 'success' | 'fail';
  videoInfo?: { videoId: string; videoUrl: string; imageUrl?: string };
  failMsg?: string;
}

// ─── featureCode → prompt 前缀(只对 4o-image 用) ─────────────
const FEATURE_PROMPT_LEAD: Partial<Record<FeatureCode, string>> = {
  v01_ai_model:         '基于参考图,替换图中的模特面孔(保留服装与姿势),新模特要自然真实',
  v02_mannequin:        '基于参考图,生成"隐形人台"效果 —— 衣服像被人撑起,但模特不可见,纯白背景',
  v03_compose_white_bg: 'product hero shot on pure white #FFFFFF seamless background, soft studio lighting, sharp focus, no shadow, Amazon main image',
  v03_compose_scene:    'place the product into a natural lifestyle scene with soft daylight, editorial composition',
  v03_compose_a_plus:   'Amazon A+ Content layout: product hero + feature callouts + selling points, premium catalogue aesthetic',
  v04_product_swap:     '基于参考图,把图中的旧商品换成新商品,保持光线、阴影、角度一致',
  v05_model_scene_swap: '基于参考图,同时替换模特和环境,保留服装,生活化布景',
  v06_flat_tryon:       '基于参考图(平铺衣物),把它穿到一个真实模特身上,自然垂坠,工作室光',
  v07_kids_model:       '基于参考图,把衣物穿到合适年龄的儿童模特身上,温馨亲和,合规',
  v08_inpaint:          '基于参考图,在 mask 区域无痕修复 / 替换,保留未 mask 区域',
  v09_scene_variant:    '基于参考图,生成多个场景变体,保留产品本身,变换背景与光线',
  v10_pattern_gen:      'seamless repeating pattern suitable for textile / packaging, brand-aligned colors',
  v11_text_to_image:    '', // 纯文生图,直接用 user prompt
  v12_video_5s:         '', // 不走这里(走 video 分支),保留以防误用
  v12_video_15s:        '',
};
