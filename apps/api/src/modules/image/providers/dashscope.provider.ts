import { Injectable, Logger } from '@nestjs/common';
import type {
  ImageGenerationProvider,
  GenerateRequest,
  GenerateResult,
  GeneratedOutput,
  ProviderCapabilities,
  FeatureCode,
} from './image-provider.interface';

/**
 * 阿里云 DashScope / 通义万相 (Wanx) Provider —— 一把 DASHSCOPE_API_KEY 覆盖图 + 视频。
 *
 * 与 LLM(Qwen)、联网搜索共用同一个 DASHSCOPE_API_KEY。三类异步任务,统一"提交 task →
 * 轮询 /tasks/{id}"：
 *   - 文生图   : POST .../services/aigc/text2image/image-synthesis      (wanx2.1-t2i-turbo)
 *   - 图像编辑 : POST .../services/aigc/image2image/image-synthesis     (wanx2.1-imageedit, function=description_edit)
 *   - 视频     : POST .../services/aigc/video-generation/video-synthesis (t2v / i2v turbo)
 *   提交带 header X-DashScope-Async: enable → {output:{task_id, task_status}}。
 *   轮询 GET .../tasks/{task_id} → task_status SUCCEEDED/FAILED, 结果在 output.results[].url
 *   或 output.video_url。
 *
 * "全量"策略(与 kie-ai 同思路): 有参考图(sourceImageUrls)的 feature 走图像编辑模型 +
 * 指令前缀(换脸/换品/试穿/修图…);无参考图的走文生图。Wanx 不擅长的会以"最佳努力"
 * 完成,失败由轮询如实抛错,绝不假装成功。模型名全部可经 env 覆盖,exact id 不卡。
 *
 * 注: 文生图已实测打通; 图像编辑 / 视频按 DashScope 文档接口实现, 首次使用请确认账号已在
 *      百炼控制台开通对应万相模型(图编辑 / 视频是独立开通项)。
 */
@Injectable()
export class DashScopeImageProvider implements ImageGenerationProvider {
  readonly name = 'dashscope';
  private readonly logger = new Logger(DashScopeImageProvider.name);

  readonly capabilities: ProviderCapabilities = {
    features: [
      'v01_ai_model', 'v02_mannequin',
      'v03_compose_white_bg', 'v03_compose_scene', 'v03_compose_a_plus',
      'v04_product_swap', 'v05_model_scene_swap',
      'v06_flat_tryon', 'v07_kids_model',
      'v08_inpaint', 'v09_scene_variant',
      'v10_pattern_gen', 'v11_text_to_image',
      'v12_video_5s', 'v12_video_15s',
    ],
    maxConcurrency: 3,
    qualities: ['1k', '2k'],
  };

  private get apiKey(): string {
    return (process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY || '').trim();
  }
  private get base(): string {
    return (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/api/v1').replace(/\/+$/, '');
  }
  private get t2iModel(): string { return process.env.WANX_T2I_MODEL?.trim() || 'wanx2.1-t2i-plus'; }
  private get editModel(): string { return process.env.WANX_EDIT_MODEL?.trim() || 'wanx2.1-imageedit'; }
  private get bgModel(): string { return process.env.WANX_BG_MODEL?.trim() || 'wanx-background-generation-v2'; }
  private get t2vModel(): string { return process.env.WANX_T2V_MODEL?.trim() || 'wanx2.1-t2v-turbo'; }
  private get i2vModel(): string { return process.env.WANX_I2V_MODEL?.trim() || 'wanx2.1-i2v-turbo'; }
  private get pollMs(): number { return Math.max(1500, Number(process.env.WANX_POLL_MS || 3000)); }
  private get maxWaitMs(): number { return Math.max(30_000, Number(process.env.WANX_MAX_WAIT_MS || 300_000)); }

  // ─── 主入口 ──────────────────────────────────────────────────
  async generate(req: GenerateRequest): Promise<GenerateResult> {
    if (!this.apiKey) {
      throw new Error('DASHSCOPE_API_KEY 未设置 —— 请在 .env 配置后重启 API');
    }
    if (req.featureCode === 'v12_video_5s' || req.featureCode === 'v12_video_15s') {
      return this.generateVideo(req);
    }
    const hasSource = (req.inputs.sourceImageUrls?.length ?? 0) > 0;
    // 「保留商品、只换背景」的能力(白底/场景/A+/场景变体) → 走专用「商品背景生成」模型(自动抠图,
    // 商品像素零损失)。失败则回退 description_edit,绝不比现状差。换色/换模特/商品替换仍走指令编辑。
    if (hasSource && BACKGROUND_FEATURES.has(req.featureCode)) {
      try {
        return await this.generateBackground(req);
      } catch (e) {
        this.logger.warn(`[dashscope] bg-gen 失败,回退 description_edit: ${(e as Error)?.message ?? e}`);
        return this.generateEdit(req);
      }
    }
    return hasSource ? this.generateEdit(req) : this.generateText2Image(req);
  }

  // ─── 商品背景生成 (自动抠图保留商品、只重做背景: 白底/场景/A+) ──
  private async generateBackground(req: GenerateRequest): Promise<GenerateResult> {
    const size = this.sizeFor(req.featureCode, req.inputs.quality);
    const baseImage = req.inputs.sourceImageUrls![0];
    // ref_prompt 只描述背景(商品由模型自动保留)。白底/A+ 不混入用户对商品的改动诉求(如换色),
    // 场景/变体才把用户的场景描述并入。
    const allowUserPrompt =
      req.featureCode === 'v03_compose_scene' || req.featureCode === 'v09_scene_variant';
    const refPrompt = [
      BG_REF_PROMPT[req.featureCode] ?? '纯白色无缝背景, 柔和影棚光',
      allowUserPrompt ? (req.inputs.prompt || '').trim() : '',
    ]
      .filter(Boolean)
      .join('. ')
      .slice(0, 2000);
    const out = await this.submitAndPoll(
      `${this.base}/services/aigc/background-generation/generation`,
      {
        model: this.bgModel,
        input: { base_image_url: baseImage, ref_prompt: refPrompt },
        parameters: { n: clampN(req.inputs.count) },
      },
    );
    return this.toImageResult(out, this.bgModel, size, req.featureCode);
  }

  // ─── 文生图 (无参考图) ───────────────────────────────────────
  private async generateText2Image(req: GenerateRequest): Promise<GenerateResult> {
    const prompt = this.buildPrompt(req);
    const size = this.sizeFor(req.featureCode, req.inputs.quality);
    const out = await this.submitAndPoll(
      `${this.base}/services/aigc/text2image/image-synthesis`,
      {
        model: this.t2iModel,
        input: { prompt, negative_prompt: req.inputs.negativePrompt || DEFAULT_NEGATIVE },
        parameters: { n: clampN(req.inputs.count), size: `${size.w}*${size.h}` },
      },
    );
    return this.toImageResult(out, this.t2iModel, size, req.featureCode);
  }

  // ─── 图像编辑 (有参考图: 换脸/换品/试穿/修图/场景…) ──────────
  private async generateEdit(req: GenerateRequest): Promise<GenerateResult> {
    // 编辑路径统一追加保结构约束，缓解 description_edit 重绘导致的结构缺失/变形。
    const prompt = `${this.buildPrompt(req)}. ${EDIT_PRESERVE}`.slice(0, 4000);
    const size = this.sizeFor(req.featureCode, req.inputs.quality);
    const baseImage = req.inputs.sourceImageUrls![0];
    const maskUrl = (req.inputs.extras?.maskUrl as string | undefined) || undefined;
    // v08 修图带 mask → 局部重绘; 其余 → 指令编辑
    const func = req.featureCode === 'v08_inpaint' && maskUrl ? 'description_edit_with_mask' : 'description_edit';
    const out = await this.submitAndPoll(
      `${this.base}/services/aigc/image2image/image-synthesis`,
      {
        model: this.editModel,
        input: {
          function: func,
          prompt,
          base_image_url: baseImage,
          ...(func === 'description_edit_with_mask' ? { mask_image_url: maskUrl } : {}),
        },
        parameters: { n: clampN(req.inputs.count) },
      },
    );
    return this.toImageResult(out, this.editModel, size, req.featureCode);
  }

  // ─── 视频 (t2v / i2v) ────────────────────────────────────────
  private async generateVideo(req: GenerateRequest): Promise<GenerateResult> {
    const prompt = [req.inputs.prompt, 'cinematic product showcase, smooth camera motion, e-commerce friendly']
      .filter(Boolean)
      .join('. ');
    const hasSource = (req.inputs.sourceImageUrls?.length ?? 0) > 0;
    const model = hasSource ? this.i2vModel : this.t2vModel;
    const out = await this.submitAndPoll(
      `${this.base}/services/aigc/video-generation/video-synthesis`,
      {
        model,
        input: {
          prompt,
          ...(hasSource ? { img_url: req.inputs.sourceImageUrls![0] } : {}),
        },
        parameters: { size: '1280*720' },
      },
    );
    const url = this.extractVideoUrl(out);
    if (!url) throw new Error('DashScope 视频生成没有返回 URL');
    const durationMs = (req.featureCode === 'v12_video_15s' ? 10 : 5) * 1000;
    return {
      outputs: [{
        url,
        width: 720,
        height: 1280,
        mimeType: 'video/mp4',
        durationMs,
        metadata: { featureCode: req.featureCode, model },
      }],
      modelInfo: { provider: this.name, model },
    };
  }

  // ─── 提交 + 轮询 ─────────────────────────────────────────────
  private async submitAndPoll(endpoint: string, body: unknown): Promise<DashScopeOutput> {
    const submit = await this.postJson<DashScopeEnvelope>(endpoint, body, { 'X-DashScope-Async': 'enable' });
    if (submit.code) {
      throw new Error(`DashScope 提交失败 ${submit.code}: ${submit.message ?? ''}`);
    }
    const taskId = submit.output?.task_id;
    if (!taskId) throw new Error(`DashScope 未返回 task_id: ${JSON.stringify(submit).slice(0, 200)}`);
    this.logger.log(`[dashscope] task created ${taskId}`);
    return this.pollTask(taskId);
  }

  private async pollTask(taskId: string): Promise<DashScopeOutput> {
    const url = `${this.base}/tasks/${encodeURIComponent(taskId)}`;
    const deadline = Date.now() + this.maxWaitMs;
    let lastErr: unknown = null;
    while (Date.now() < deadline) {
      try {
        const res = await this.getJson<DashScopeEnvelope>(url);
        const status = res.output?.task_status;
        if (status === 'SUCCEEDED') return res.output!;
        if (status === 'FAILED' || status === 'UNKNOWN') {
          throw new Error(`DashScope 任务失败: ${res.output?.message || res.message || status}`);
        }
        // PENDING / RUNNING → 继续
      } catch (e) {
        if (e instanceof Error && /任务失败/.test(e.message)) throw e;
        lastErr = e;
      }
      await sleep(this.pollMs);
    }
    if (lastErr) throw lastErr;
    throw new Error(`DashScope 任务超时(${this.maxWaitMs / 1000}s) task=${taskId}`);
  }

  private toImageResult(out: DashScopeOutput, model: string, size: { w: number; h: number }, code: FeatureCode): GenerateResult {
    const urls = (out.results ?? [])
      .map((r) => r.url)
      .filter((u): u is string => typeof u === 'string' && u.length > 0);
    if (urls.length === 0) {
      throw new Error('DashScope 图像生成没有返回任何 URL(可能触发内容审核或模型未开通)');
    }
    const outputs: GeneratedOutput[] = urls.map((url) => ({
      url,
      width: size.w,
      height: size.h,
      mimeType: 'image/png',
      metadata: { featureCode: code, model },
    }));
    return { outputs, modelInfo: { provider: this.name, model } };
  }

  private extractVideoUrl(out: DashScopeOutput): string | null {
    if (typeof out.video_url === 'string' && out.video_url) return out.video_url;
    const r = out.results?.[0];
    return (r?.video_url || r?.url) ?? null;
  }

  // ─── prompt / size ──────────────────────────────────────────
  private buildPrompt(req: GenerateRequest): string {
    const lead = FEATURE_PROMPT_LEAD[req.featureCode] ?? '';
    const userPrompt = (req.inputs.prompt || '').trim();
    return [lead, userPrompt].filter(Boolean).join('. ').slice(0, 4000) || 'product photo';
  }

  private sizeFor(code: FeatureCode, _q?: '1k' | '2k' | '4k'): { w: number; h: number } {
    if (code === 'v03_compose_scene' || code === 'v03_compose_a_plus') return { w: 1280, h: 720 };
    if (code === 'v01_ai_model' || code === 'v06_flat_tryon' || code === 'v07_kids_model') return { w: 720, h: 1280 };
    return { w: 1024, h: 1024 };
  }

  estimateSeconds(code: FeatureCode): number {
    if (code === 'v12_video_15s') return 240;
    if (code === 'v12_video_5s') return 150;
    return 25;
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    if (!this.apiKey) return { ok: false, detail: 'DASHSCOPE_API_KEY 未设置' };
    return { ok: true, detail: 'configured' };
  }

  // ─── 通用 HTTP ─────────────────────────────────────────────
  private async postJson<T>(url: string, body: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return this.handle<T>(res);
  }

  private async getJson<T>(url: string): Promise<T> {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal: AbortSignal.timeout(30_000),
    });
    return this.handle<T>(res);
  }

  private async handle<T>(res: Response): Promise<T> {
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`DashScope HTTP ${res.status}: ${text.slice(0, 400)}`);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`DashScope 非 JSON 响应: ${text.slice(0, 200)}`);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function clampN(n: number | undefined): number {
  if (!n || n < 1) return 1;
  return Math.min(4, Math.floor(n));
}

// ─── DashScope 响应类型 ───────────────────────────────────────
interface DashScopeEnvelope {
  code?: string;
  message?: string;
  request_id?: string;
  output?: DashScopeOutput;
}
interface DashScopeOutput {
  task_id?: string;
  task_status?: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  message?: string;
  video_url?: string;
  results?: Array<{ url?: string; video_url?: string }>;
}

// 文生图默认负向提示词（提升出图质量）。调用方显式给了 negativePrompt 则用调用方的。
const DEFAULT_NEGATIVE =
  '低质量, 模糊, 噪点, 变形, 畸变, 比例失调, 多余的物体, 多余的手指, 文字, 水印, logo, 签名, 杂乱背景, 低分辨率, 过曝, 偏色, 塑料感';

// 图像编辑统一追加：强约束保结构，缓解 description_edit「重绘整图」导致的结构缺失/变形。
const EDIT_PRESERVE =
  '严格保持原商品的结构、形状、比例、各部件、纹理与拍摄角度完全不变，只按指令做必要改动，不得重绘、扭曲、增删或臆造任何结构与细节';

// 走「商品背景生成」(自动抠图保留商品、只换背景) 的能力 —— 结构无损,适合白底主图/场景图。
const BACKGROUND_FEATURES = new Set<FeatureCode>([
  'v03_compose_white_bg',
  'v03_compose_scene',
  'v03_compose_a_plus',
  'v09_scene_variant',
]);

// 「商品背景生成」的背景描述(只描述背景,商品由模型自动保留,不要在这里写改商品的指令)。
const BG_REF_PROMPT: Partial<Record<FeatureCode, string>> = {
  v03_compose_white_bg: '纯白色 RGB(255,255,255) 无缝背景, 均匀柔和影棚光, 商品边缘干净, 无阴影、无道具、无文字, 亚马逊主图风格',
  v03_compose_scene:    '贴合商品用途的真实生活场景背景, 柔和自然光, 杂志级氛围, 浅景深',
  v03_compose_a_plus:   '简洁高级的纯色或柔和渐变背景, 留白克制, 适合亚马逊 A+ 版式',
  v09_scene_variant:    '多样化生活场景背景, 自然光线, 电商品质',
};

// ─── featureCode → 指令前缀 ───────────────────────────────────
const FEATURE_PROMPT_LEAD: Partial<Record<FeatureCode, string>> = {
  v01_ai_model:         '基于参考图替换图中的模特面孔(保留服装与姿势),新模特自然真实',
  v02_mannequin:        '把衣服做成"隐形人台"效果(衣服像被人撑起、模特不可见),纯白背景',
  v03_compose_white_bg: '把商品完整、居中放到纯白 RGB(255,255,255) 无缝背景上,商品约占画面 85%,无阴影无倒影无道具无文字无水印,均匀柔和影棚光,边缘干净、锐利对焦,高清电商产品摄影,符合亚马逊主图规范',
  v03_compose_scene:    '把商品自然真实地融入贴合其用途的生活场景,柔和自然光,杂志级构图,浅景深突出商品,高清电商品质',
  v03_compose_a_plus:   '亚马逊 A+ 版式:商品主体大图 + 简洁卖点标注,留白克制,高级目录质感,高清',
  v04_product_swap:     '把图中旧商品替换成目标商品,保持光线、阴影、角度一致',
  v05_model_scene_swap: '同时替换模特与环境,保留服装,生活化布景',
  v06_flat_tryon:       '把平铺衣物穿到真实模特身上,自然垂坠,影棚光',
  v07_kids_model:       '把衣物穿到合适年龄的儿童模特身上,温馨亲和、合规',
  v08_inpaint:          '在 mask 区域无痕修复 / 替换,保留未 mask 区域',
  v09_scene_variant:    '保留产品本身,生成多个背景与光线的场景变体',
  v10_pattern_gen:      '可用于纺织 / 包装的无缝重复印花,品牌配色',
  v11_text_to_image:    '',
  v12_video_5s:         '',
  v12_video_15s:        '',
};
