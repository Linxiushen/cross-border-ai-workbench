import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const PRICING_RULES = [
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
  // Qwen-Max 价格映射: ¥2.4/1M 输入 ≈ ¥0.0024/1k → 取整 3 credits；¥9.6/1M 输出 ≈ ¥0.0096/1k → 取整 10 credits.
  // LLM_MODEL_OVERRIDE=qwen-max 时所有 agent.converse 走这两条规则.
  { featureCode: 'agent_call_qwen', unitCost: 3, unit: 'per_1k_tokens_input', description: 'Qwen 调用（输入 token）' },
  { featureCode: 'agent_call_qwen_output', unitCost: 10, unit: 'per_1k_tokens_output', description: 'Qwen 调用（输出 token）' },
];

const TEMPLATES = [
  { category: 'white_bg', name: '纯白底商品图', promptTemplate: 'product on pure white background, studio lighting, e-commerce style' },
  { category: 'scene', name: '北欧家居场景', promptTemplate: 'product in scandinavian interior, soft natural light, minimalist' },
  { category: 'scene', name: '户外自然场景', promptTemplate: 'product in outdoor natural setting, golden hour' },
  { category: 'a_plus', name: 'A+ 卖点对比图', promptTemplate: 'product feature highlight, infographic style, before/after comparison' },
  { category: 'model_face', name: '欧美女性模特', promptTemplate: 'caucasian female model, professional photoshoot, e-commerce' },
  { category: 'model_face', name: '东亚女性模特', promptTemplate: 'east asian female model, professional photoshoot' },
  { category: 'model_face', name: '东南亚女性模特', promptTemplate: 'southeast asian female model, professional photoshoot' },
];

async function main() {
  console.log('Seeding pricing rules...');
  for (const rule of PRICING_RULES) {
    await prisma.pricingRule.upsert({
      where: { featureCode: rule.featureCode },
      update: rule,
      create: rule,
    });
  }

  console.log('Seeding templates...');
  for (const tpl of TEMPLATES) {
    const existing = await prisma.template.findFirst({ where: { name: tpl.name } });
    if (!existing) await prisma.template.create({ data: tpl });
  }

  console.log('Done.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
