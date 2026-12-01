import { Injectable, Optional } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { ImageService } from '../../modules/image/image.service';
import { BillingService } from '../../modules/billing/billing.service';
import { PrismaService } from '../../common/prisma.service';
import { SemanticCacheService } from '../../modules/semantic-cache/semantic-cache.service';
import { randomUUID } from 'node:crypto';
import { imageJobBilling } from './image-job-billing';

/**
 * Qwen / 通义 媒体能力 —— 把 DASHSCOPE_API_KEY 这一把钥匙背后**已实现但没暴露**的能力
 * 拆成 agent 可直接发现/调用的独立工具(之前全挤在 image_generate 的 feature_code 里,
 * 模型基本发现不了视频、试穿、局部修图、视觉理解)。
 *
 *   - video_generate   : Wanx 文生视频 / 图生视频(v12_video_5s / 15s)
 *   - image_edit       : Wanx 图像编辑(换品 / 局部重绘 / 试穿 / 换模特 / 人台)——必须给原图
 *   - vision_analyze   : Qwen-VL 视觉理解 / OCR ——看竞品主图、读标签、点评自己的图
 *
 * video/edit 复用 ImageService.createJob(同一条 Wanx 管线,只是 featureCode 不同);
 * vision 直连 DashScope 多模态生成端点(qwen-vl-max)。
 */

const DASHSCOPE_BASE = () => process.env.DASHSCOPE_BASE_URL?.trim() || 'https://dashscope.aliyuncs.com/api/v1';
const DASHSCOPE_KEY = () => process.env.DASHSCOPE_API_KEY?.trim() || process.env.QWEN_API_KEY?.trim() || '';

/** 轮询 imageJob 直到 done / 失败 / 超时 —— 与 ImageGenerationTool 同一套打法 */
async function pollJob(prisma: PrismaService, jobId: string, maxMs: number) {
  const start = Date.now();
  let job = await prisma.imageJob.findUnique({ where: { id: jobId } });
  while (job && (job.status === 'queued' || job.status === 'running')) {
    if (Date.now() - start > maxMs) break;
    await new Promise((r) => setTimeout(r, 800));
    job = await prisma.imageJob.findUnique({ where: { id: jobId } });
  }
  return job;
}

// ════════════════════════════════════════════════════════════════
// video_generate —— 文生视频 / 图生视频
// ════════════════════════════════════════════════════════════════
@Injectable()
export class VideoGenerateTool implements MCPTool {
  constructor(
    private readonly image: ImageService,
    private readonly billing: BillingService,
    private readonly prisma: PrismaService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'video_generate',
    description:
      '生成短视频(通义万相 Wanx)。纯文字描述 = 文生视频;给 source_asset_id 让一张商品图动起来 = 图生视频。适合做主图视频、广告素材、社媒短片。返回 MP4 视频 URL。生视频较慢(约 1-4 分钟)且烧 credits。',
    avgDurationSec: 120,
    preferredTier: 'sonnet',
    complexity: 'high',
    // requiresApproval 去除：聊天前端无审批 UI，开启会让调用挂起至 5min 超时（详见 image_generate 注释）。
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '视频内容/镜头/氛围描述' },
        source_asset_id: { type: 'string', description: '已上传商品图的 asset id(可选,给了就做图生视频让该图动起来)' },
        duration_seconds: { type: 'integer', enum: [5, 15], description: '时长,5 或 15 秒,默认 5' },
        market: { type: 'string', enum: ['us', 'eu', 'east_asia', 'sea', 'sa', 'africa'], description: '目标市场(影响风格)' },
      },
      required: ['prompt'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    let sourceImageUrls: string[] | undefined;
    if (input.source_asset_id) {
      const asset = await this.prisma.asset.findUnique({ where: { id: input.source_asset_id } });
      if (asset && asset.tenantId === ctx.tenantId && asset.cdnUrl) sourceImageUrls = [asset.cdnUrl];
    }
    const featureCode = input.duration_seconds === 15 ? 'v12_video_15s' : 'v12_video_5s';

    const result = await this.image.createJob(ctx.tenantId, ctx.userId, {
      featureCode,
      inputs: { prompt: input.prompt, sourceImageUrls, market: input.market, quality: '1k' },
      count: 1,
    });

    const job = await pollJob(this.prisma, result.jobId, 300_000);
    if (!job || job.status !== 'done') {
      throw new Error(`视频生成失败:${job?.errorMsg ?? '超时(视频较慢,可稍后在素材库查看任务结果)'}`);
    }

    const assets = await this.prisma.asset.findMany({ where: { id: { in: job.outputAssetIds } } });
    const artifacts = assets.map((a) => ({ kind: 'video' as const, url: a.cdnUrl ?? a.storageUrl, id: a.id }));

    const settledBilling = await imageJobBilling(this.prisma, this.billing, ctx, result.jobId, result.estimatedCredits);
    return {
      output: {
        job_id: result.jobId,
        kind: sourceImageUrls ? '图生视频' : '文生视频',
        duration_seconds: input.duration_seconds === 15 ? 15 : 5,
        video_urls: artifacts.map((a) => a.url),
        ...settledBilling.output,
      },
      artifacts,
      creditsCharged: settledBilling.creditsCharged,
    };
  }
}

// ════════════════════════════════════════════════════════════════
// image_edit —— 在已有原图上编辑(换品 / 局部重绘 / 试穿 / 换模特 / 人台 / 场景变体)
// ════════════════════════════════════════════════════════════════
const EDIT_FEATURE: Record<string, string> = {
  product_swap: 'v04_product_swap',       // 把场景里的商品换成你的
  inpaint: 'v08_inpaint',                 // 局部重绘/去瑕疵/改细节
  try_on: 'v06_flat_tryon',               // 平铺服饰试穿到模特
  ai_model_swap: 'v01_ai_model',          // 换模特脸(保留衣着/姿态)
  model_scene_swap: 'v05_model_scene_swap', // 真人换模特 + 换场景
  mannequin: 'v02_mannequin',             // 人台/隐形模特效果
  scene_variant: 'v09_scene_variant',     // 同主体换不同场景变体
};

@Injectable()
export class ImageEditTool implements MCPTool {
  constructor(
    private readonly image: ImageService,
    private readonly billing: BillingService,
    private readonly prisma: PrismaService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'image_edit',
    description:
      '在一张已上传的原图上做编辑(通义万相图像编辑):product_swap 换成你的商品、inpaint 局部重绘/去瑕疵、try_on 服饰试穿、ai_model_swap 换模特脸、model_scene_swap 真人换模特+场景、mannequin 人台效果、scene_variant 换场景变体。必须给 source_asset_id。返回编辑后的图片 URL。',
    avgDurationSec: 12,
    preferredTier: 'sonnet',
    complexity: 'medium',
    // requiresApproval 去除：聊天前端无审批 UI，开启会让调用挂起至 5min 超时（详见 image_generate 注释）。
    input_schema: {
      type: 'object',
      properties: {
        edit_type: { type: 'string', enum: Object.keys(EDIT_FEATURE), description: '编辑类型' },
        source_asset_id: { type: 'string', description: '要编辑的原图 asset id(必填)' },
        prompt: { type: 'string', description: '编辑指令/想要的效果描述' },
        market: { type: 'string', enum: ['us', 'eu', 'east_asia', 'sea', 'sa', 'africa'], description: '目标市场(影响模特/风格)' },
        count: { type: 'integer', minimum: 1, maximum: 4, description: '生成张数,默认 1' },
      },
      required: ['edit_type', 'source_asset_id'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const asset = await this.prisma.asset.findUnique({ where: { id: input.source_asset_id } });
    if (!asset || asset.tenantId !== ctx.tenantId || !asset.cdnUrl) {
      throw new Error('原图未找到或无访问权限,请先上传图片再编辑(image_edit 需要 source_asset_id)。');
    }
    const featureCode = EDIT_FEATURE[input.edit_type];
    if (!featureCode) throw new Error(`不支持的 edit_type: ${input.edit_type}`);

    const result = await this.image.createJob(ctx.tenantId, ctx.userId, {
      featureCode: featureCode as any,
      inputs: { prompt: input.prompt, sourceImageUrls: [asset.cdnUrl], market: input.market, count: input.count, quality: '1k' },
      count: input.count,
    });

    const job = await pollJob(this.prisma, result.jobId, 120_000);
    if (!job || job.status !== 'done') {
      throw new Error(`图像编辑失败:${job?.errorMsg ?? '超时'}`);
    }
    const assets = await this.prisma.asset.findMany({ where: { id: { in: job.outputAssetIds } } });
    const artifacts = assets.map((a) => ({ kind: 'image' as const, url: a.cdnUrl ?? a.storageUrl, id: a.id }));

    const settledBilling = await imageJobBilling(this.prisma, this.billing, ctx, result.jobId, result.estimatedCredits);
    return {
      output: { job_id: result.jobId, edit_type: input.edit_type, image_count: artifacts.length, image_urls: artifacts.map((a) => a.url), ...settledBilling.output },
      artifacts,
      creditsCharged: settledBilling.creditsCharged,
    };
  }
}

// ════════════════════════════════════════════════════════════════
// vision_analyze —— Qwen-VL 视觉理解 / OCR
// ════════════════════════════════════════════════════════════════
@Injectable()
export class VisionAnalyzeTool implements MCPTool {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    @Optional() private readonly cache?: SemanticCacheService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'vision_analyze',
    description:
      '看图说话(Qwen-VL 视觉理解 + OCR)。给一张图(asset_id 或 image_url)+ 一个问题,模型会描述/分析/读取图中文字。用途:点评自家主图合规与卖点、拆解竞品 listing 截图、读取产品标签/包装文字、识别图中物体/材质/场景。返回分析文本。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '你想让它分析/回答什么(如"这张主图有哪些合规风险?"、"读出标签上的全部文字")' },
        asset_id: { type: 'string', description: '已上传图片的 asset id(asset_id 与 image_url 二选一)' },
        image_url: { type: 'string', description: '公网可访问的图片 URL(asset_id 与 image_url 二选一)' },
      },
      required: ['prompt'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    // 解析图片 URL
    let imageUrl: string | undefined = typeof input.image_url === 'string' ? input.image_url.trim() : undefined;
    if (!imageUrl && input.asset_id) {
      const asset = await this.prisma.asset.findUnique({ where: { id: input.asset_id } });
      if (asset && asset.tenantId === ctx.tenantId) imageUrl = asset.cdnUrl ?? asset.storageUrl ?? undefined;
    }
    if (!imageUrl) {
      throw new Error('请提供要分析的图片:asset_id(已上传素材)或 image_url(公网图片地址)。');
    }

    const apiKey = DASHSCOPE_KEY();
    if (!apiKey) {
      throw new Error('视觉分析暂未接入:后台缺少 DASHSCOPE_API_KEY,请联系管理员配置后再试。');
    }
    const model = process.env.QWEN_VL_MODEL?.trim() || 'qwen-vl-max';
    // 精确缓存：同一张图 + 同一个问题是幂等的(图片内容不变)，命中就免掉一次 Qwen-VL 调用与扣费。
    const cacheKey = `${model}\n::${String(input.prompt)}\n::${imageUrl}`;
    const cacheOpts = { tenantId: ctx.tenantId, purpose: 'vision_analyze', exactOnly: true } as const;
    if (this.cache) {
      const hit = await this.cache.get(cacheKey, cacheOpts).catch(() => null);
      if (hit && hit.hit !== 'miss' && hit.value) {
        return {
          output: { analysis: hit.value, image_url: imageUrl, model, cached: true },
          artifacts: [{ kind: 'text', text: hit.value }],
          creditsCharged: 0,
          provenance: { source: 'cached_real', confidence: 0.9, freshness: new Date().toISOString(), note: 'Qwen-VL 视觉分析(命中精确缓存:同图同问，免重复调用)。' },
        };
      }
    }
    const res = await fetch(`${DASHSCOPE_BASE()}/services/aigc/multimodal-generation/generation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: { messages: [{ role: 'user', content: [{ image: imageUrl }, { text: String(input.prompt) }] }] },
        parameters: {},
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Qwen-VL 视觉分析失败(${res.status}):${body.slice(0, 180)}`);
    }
    const data: any = await res.json().catch(() => ({}));
    const content = data?.output?.choices?.[0]?.message?.content;
    let text = '';
    if (Array.isArray(content)) text = content.map((c: any) => c?.text ?? '').join('').trim();
    else if (typeof data?.output?.text === 'string') text = data.output.text.trim();
    if (!text) throw new Error('Qwen-VL 返回为空,请换个问法或检查图片是否可访问。');
    // 写入精确缓存，供后续同图同问命中（exactOnly：不付 embed 成本）。
    if (this.cache) await this.cache.set(cacheKey, text, cacheOpts).catch(() => undefined);

    const credits = 5;
    // 真实扣费 —— ctx.trackCreditUsage 没有任何调用方注入(运行时/MCP server 都不传),
    // 之前 creditsCharged:5 只是摆设、实际一分不扣。这里走和 skills/category-research
    // 一样的真实 chargeUsage 路径(幂等 refId,重试不重复扣)。
    const refId = randomUUID();
    const charge = await this.billing
      .chargeUsage({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        credits,
        refType: 'vision_analyze',
        refId,
        metadata: { model },
      })
      .catch(() => undefined);
    if (charge && ctx.emit) {
      ctx.emit({ type: 'credit_used', amount: credits, balance: charge.balanceAfter });
    }

    return {
      output: { analysis: text, image_url: imageUrl, model, estimated_credits: credits, credits_charged: charge ? credits : null, billing_status: charge ? 'settled' : 'pending_reconciliation', billing_reference: refId },
      artifacts: [{ kind: 'text', text }],
      creditsCharged: charge ? credits : undefined,
      provenance: { source: 'real', confidence: 0.9, freshness: new Date().toISOString(), note: 'Qwen-VL 多模态视觉分析(实时调用)。' },
    };
  }
}

/** 统一注册数组 */
export const QWEN_MEDIA_TOOLS = [VideoGenerateTool, ImageEditTool, VisionAnalyzeTool] as const;
