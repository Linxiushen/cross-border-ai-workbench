import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { ImageService } from '../../modules/image/image.service';
import { BillingService } from '../../modules/billing/billing.service';
import { PrismaService } from '../../common/prisma.service';
import { imageJobBilling } from './image-job-billing';

const FEATURE_LABELS: Record<string, string> = {
  v01_ai_model: 'AI 模特换脸',
  v02_mannequin: '人台模特生成',
  v03_compose_white_bg: '白底商品图',
  v03_compose_scene: '场景商品图',
  v03_compose_a_plus: 'A+ 卖点图',
  v04_product_swap: '商品替换',
  v05_model_scene_swap: '真人换模特+场景',
  v11_text_to_image: '文生图',
};

// 这些能力本质是"对用户原图做编辑"——provider 仅凭 sourceImageUrls 是否存在来决定走图编辑
// 还是文生图。缺原图会被静默降级成"凭空生成一张无关图"，既是错误输出又虚报功能已执行。
const SOURCE_REQUIRED_FEATURES = new Set<string>([
  'v01_ai_model',
  'v04_product_swap',
  'v05_model_scene_swap',
  'v06_flat_tryon',
  'v07_kids_model',
  'v08_inpaint',
]);

@Injectable()
export class ImageGenerationTool implements MCPTool {
  constructor(
    private readonly image: ImageService,
    private readonly billing: BillingService,
    private readonly prisma: PrismaService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'image_generate',
    description:
      '生成商品/模特图。根据 feature_code 选择能力（v01_ai_model 换模特脸、v03_compose_white_bg 白底、v03_compose_scene 场景图、v11_text_to_image 文生图）。可选 source_asset_id 提供原图。返回生成的图片 URL 数组。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    // 注：原 requiresApproval=true 做 HITL，但聊天前端未渲染审批弹窗 → 一调用就挂起等审批、5min 超时，
    // 用户只看到"没反应"。生图是用户显式请求且有 credit_used 回执，去掉阻塞式审批；
    // 若要恢复 HITL，必须先在聊天里内联实现审批 UI（处理 tool_approval_request 事件）。
    input_schema: {
      type: 'object',
      properties: {
        feature_code: {
          type: 'string',
          enum: Object.keys(FEATURE_LABELS),
          description: '要使用的图像生成能力',
        },
        prompt: { type: 'string', description: '风格/内容描述（可选）' },
        source_asset_id: { type: 'string', description: '已上传原图的 asset id（可选）' },
        market: {
          type: 'string',
          enum: ['us', 'eu', 'east_asia', 'sea', 'sa', 'africa'],
          description: '目标市场（影响 AI 模特肤色与风格）',
        },
        count: { type: 'integer', minimum: 1, maximum: 8, description: '生成张数，默认 1' },
      },
      required: ['feature_code'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    let sourceImageUrls: string[] | undefined;
    if (input.source_asset_id) {
      const asset = await this.prisma.asset.findUnique({ where: { id: input.source_asset_id } });
      if (asset && asset.tenantId === ctx.tenantId && asset.cdnUrl) {
        sourceImageUrls = [asset.cdnUrl];
      } else {
        // 提供了 source_asset_id 却查不到/跨租户/无 cdnUrl —— 不能静默吞掉，否则编辑类
        // 能力会被降级成文生图，凭空造一张无关图却仍上报成功。如实抛错。
        throw new Error(
          `源图 ${input.source_asset_id} 不存在或不属于当前租户（或尚无可用 URL）`,
        );
      }
    }

    // 编辑类能力必须有原图，否则 provider 会静默走文生图、伪造一张无关图片并虚报功能已执行。
    if (SOURCE_REQUIRED_FEATURES.has(input.feature_code) && !sourceImageUrls) {
      throw new Error(
        `能力 ${FEATURE_LABELS[input.feature_code] ?? input.feature_code} 需要原图，请提供 source_asset_id`,
      );
    }

    // 张数以工具声明（默认 1）为准：显式传 count ?? 1，避免 service.defaultCount 把
    // v01_ai_model 默认替换为 4，造成用户按"1 张"批准却被计费 4 张。
    const count = input.count ?? 1;

    const result = await this.image.createJob(ctx.tenantId, ctx.userId, {
      featureCode: input.feature_code,
      inputs: {
        prompt: input.prompt,
        sourceImageUrls,
        market: input.market,
        count,
        quality: '1k',
      },
      count,
    });

    const jobId = result.jobId;
    const start = Date.now();
    let job = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    while (job && (job.status === 'queued' || job.status === 'running')) {
      if (Date.now() - start > 120_000) break;
      await new Promise((r) => setTimeout(r, 500));
      job = await this.prisma.imageJob.findUnique({ where: { id: jobId } });
    }

    if (!job || job.status !== 'done') {
      throw new Error(`Image generation failed: ${job?.errorMsg ?? 'timeout'}`);
    }

    const assets = await this.prisma.asset.findMany({ where: { id: { in: job.outputAssetIds } } });
    const artifacts = assets.map((a) => ({
      kind: a.mimeType.startsWith('video') ? ('video' as const) : ('image' as const),
      url: a.cdnUrl ?? a.storageUrl,
      id: a.id,
    }));

    const settledBilling = await imageJobBilling(this.prisma, this.billing, ctx, jobId, result.estimatedCredits);

    return {
      output: {
        job_id: jobId,
        feature: FEATURE_LABELS[input.feature_code],
        image_count: artifacts.length,
        image_urls: artifacts.map((a) => a.url),
        ...settledBilling.output,
      },
      artifacts,
      creditsCharged: settledBilling.creditsCharged,
    };
  }
}
