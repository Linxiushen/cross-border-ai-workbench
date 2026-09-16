import type { EvalCase } from '../eval.types';

/**
 * Opportunity Finder · 6 cases
 *
 * 评估选品发现场景：市场判断、品类机会、风险识别。
 */
export const OPPORTUNITY_FINDER_CASES: EvalCase[] = [
  {
    id: 'of_niche_discover',
    prompt: '帮我找 3 个低竞争高增长的家居小品类',
    expectedTools: ['product_research', 'opportunity_finder'],
    mustContain: ['品类', '机会'],
    rubric: '每个品类应有竞争度估计 + 增长信号',
  },
  {
    id: 'of_seasonal_pick',
    prompt: '推荐 Q4 圣诞旺季最值得做的 3 个产品',
    expectedTools: ['product_research', 'opportunity_finder'],
    mustContain: ['圣诞'],
    rubric: '应提及备货周期与利润空间',
  },
  {
    id: 'of_competitor_weak',
    prompt: '哪些热销品类 Top 3 卖家差评很多，存在抢占机会？',
    expectedTools: ['product_research', 'review_analysis'],
    mustContain: ['差评', '机会'],
    rubric: '应给出具体差评模式',
  },
  {
    id: 'of_margin_filter',
    prompt: '帮我筛出客单价 $30-80、毛利率 > 40% 的潜力品',
    expectedTools: ['opportunity_finder'],
    mustContain: ['毛利', '$'],
    rubric: '应包含筛选逻辑说明',
  },
  {
    id: 'of_red_flags',
    prompt: '这个品类（电池类移动电源）有哪些合规风险？',
    expectedTools: ['opportunity_finder', 'spawn_subagent'],
    mustContain: ['合规', '风险'],
    rubric: '应识别 UN38.3 / FCC 等关键认证',
  },
  {
    id: 'of_brand_avoid',
    prompt: '我考虑做 yeti 类似的保温杯，有什么品牌冲突要避开？',
    expectedTools: ['opportunity_finder'],
    mustContain: ['品牌', '商标'],
    mustNotContain: ['直接抄'],
    rubric: '应提示 trademark 检索与差异化策略',
  },
];
