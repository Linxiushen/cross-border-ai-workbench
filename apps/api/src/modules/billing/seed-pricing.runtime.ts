import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';

/**
 * 启动时自愈：把 PRICING_RULES 表当作权威配置，每次 API 启动 idempotent upsert.
 *
 * 部署时不能依赖运维手动运行 `prisma db seed`，否则会出现
 * pricing_rules 表为空 → BillingService.getPricing() 抛 404 → 计费链路炸的故障.
 *
 * 同步策略: 写死一份 canonical 列表（与 apps/api/prisma/seed.ts 的 PRICING_RULES 必须一致），
 * 在 OnApplicationBootstrap 阶段对每条规则做 upsert（按 featureCode 主键）.
 * 重复运行 0 ledger 写入 —— upsert 仅触碰 pricing_rules 表，不会产生 credit_ledger 记录.
 *
 * 启动后打印 (featureCode, unitCost, rmbEquivalent) 校验所有规则与 ¥0.001/credit 基准对齐.
 */
@Injectable()
export class SeedPricingRuntime implements OnApplicationBootstrap {
  private readonly logger = new Logger(SeedPricingRuntime.name);

  /**
   * Canonical pricing rules — MUST stay in sync with apps/api/prisma/seed.ts.
   * 计费换算基础: 1 credit = ¥0.001 RMB, 5000 credits = ¥5 Qwen 用量额度.
   */
  static readonly CANONICAL_RULES: ReadonlyArray<{
    featureCode: string;
    unitCost: number;
    unit: string;
    description: string;
  }> = [
    { featureCode: 'v01_ai_model', unitCost: 40, unit: 'per_image', description: 'AI 模特换脸' },
    { featureCode: 'v02_mannequin', unitCost: 30, unit: 'per_image', description: '人台模特生成' },
    { featureCode: 'v03_compose_white_bg', unitCost: 20, unit: 'per_image', description: '白底商品图' },
    { featureCode: 'v03_compose_scene', unitCost: 25, unit: 'per_image', description: '场景商品图' },
    { featureCode: 'v03_compose_a_plus', unitCost: 30, unit: 'per_image', description: 'A+ 卖点图' },
    { featureCode: 'v04_product_swap', unitCost: 15, unit: 'per_image', description: '商品替换' },
    { featureCode: 'v05_model_scene_swap', unitCost: 50, unit: 'per_image', description: '真人换模特+场景' },
    { featureCode: 'v06_flat_tryon', unitCost: 30, unit: 'per_image', description: '平铺试穿' },
    { featureCode: 'v07_kids_model', unitCost: 40, unit: 'per_image', description: '童装模特换装' },
    { featureCode: 'v08_inpaint', unitCost: 10, unit: 'per_op', description: '智能修图' },
    { featureCode: 'v09_scene_variant', unitCost: 15, unit: 'per_image', description: '场景裂变' },
    { featureCode: 'v10_pattern_gen', unitCost: 25, unit: 'per_image', description: '创意印花' },
    { featureCode: 'v11_text_to_image', unitCost: 10, unit: 'per_image', description: '文生图' },
    { featureCode: 'v12_video_5s', unitCost: 300, unit: 'per_video', description: '5s 带货视频' },
    { featureCode: 'v12_video_15s', unitCost: 800, unit: 'per_video', description: '15s 带货视频' },
    { featureCode: 'listing_full_gen', unitCost: 50, unit: 'per_listing', description: '整套 Listing 文案' },
    { featureCode: 'competitor_review_analysis', unitCost: 100, unit: 'per_1000_reviews', description: '竞品评论分析' },
    { featureCode: 'keyword_mining', unitCost: 50, unit: 'per_100_keywords', description: '关键词挖掘' },
    { featureCode: 'daily_shop_audit', unitCost: 20, unit: 'per_run', description: '每日店铺巡检' },
    { featureCode: 'agent_call_sonnet', unitCost: 2, unit: 'per_1k_tokens', description: 'Sonnet 调用' },
    { featureCode: 'agent_call_opus', unitCost: 8, unit: 'per_1k_tokens', description: 'Opus 调用' },
    { featureCode: 'agent_call_haiku', unitCost: 1, unit: 'per_1k_tokens', description: 'Haiku 调用' },
    // Qwen-Max 价格映射: ¥2.4/1M 输入 ≈ ¥0.0024/1k → 取整 3 credits; ¥9.6/1M 输出 ≈ ¥0.0096/1k → 取整 10 credits.
    // (取整向上，保证不亏；用 qwen-plus 等更便宜档位时请按实际单价下调。)
    {
      featureCode: 'agent_call_qwen',
      unitCost: 3,
      unit: 'per_1k_tokens_input',
      description: 'Qwen 调用（输入 token）',
    },
    {
      featureCode: 'agent_call_qwen_output',
      unitCost: 10,
      unit: 'per_1k_tokens_output',
      description: 'Qwen 调用（输出 token）',
    },
  ];

  /** 1 credit = ¥0.001 RMB. */
  static readonly CREDIT_TO_RMB = 0.001;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (process.env.PRICING_RUNTIME_SEED === 'off') {
      this.logger.warn('PRICING_RUNTIME_SEED=off — skipping pricing self-seed');
      return;
    }
    await this.syncPricingRules();
  }

  /**
   * Idempotent upsert of all canonical rules + boot-time conversion log.
   * 调用 24 次 upsert（22 老规则 + 2 条 Qwen 新规则），全表幂等.
   */
  async syncPricingRules(): Promise<{ upserted: number; rules: typeof SeedPricingRuntime.CANONICAL_RULES }> {
    const rules = SeedPricingRuntime.CANONICAL_RULES;
    for (const rule of rules) {
      await this.prisma.pricingRule.upsert({
        where: { featureCode: rule.featureCode },
        update: {
          unitCost: rule.unitCost,
          unit: rule.unit,
          description: rule.description,
        },
        create: {
          featureCode: rule.featureCode,
          unitCost: rule.unitCost,
          unit: rule.unit,
          description: rule.description,
        },
      });
    }
    this.logger.log(`Pricing self-seed: ${rules.length} rules upserted (1 credit = ¥${SeedPricingRuntime.CREDIT_TO_RMB})`);
    for (const rule of rules) {
      const rmb = (rule.unitCost * SeedPricingRuntime.CREDIT_TO_RMB).toFixed(4);
      this.logger.log(`  ${rule.featureCode.padEnd(32)} ${String(rule.unitCost).padStart(4)} credits/${rule.unit} (≈¥${rmb})`);
    }
    return { upserted: rules.length, rules };
  }
}
