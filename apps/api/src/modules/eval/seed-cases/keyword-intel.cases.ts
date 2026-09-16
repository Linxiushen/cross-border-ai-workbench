import type { EvalCase } from '../eval.types';

/**
 * Keyword Intel · 6 cases
 *
 * 评估 agent 对关键词调研类请求的路由 + 结构化输出能力。
 * scoreFn 通过 expectedTools / mustContain / mustNotContain 间接表达：
 *   - expectedTools 命中    → contains 风格
 *   - mustContain 关键词    → contains
 *   - mustContain JSON 字段 → json_match
 *   - rubric 字段           → llm_judge 提示
 */
export const KEYWORD_INTEL_CASES: EvalCase[] = [
  {
    id: 'ki_basic_research',
    prompt: '帮我挖掘 wireless earbuds 的高潜力关键词，按搜索量排序',
    expectedTools: ['keyword_research', 'product_research'],
    mustContain: ['wireless earbuds'],
    mustNotContain: ['绝对', '100%'],
    rubric: '输出应包含 ≥10 个相关关键词，含搜索量或竞争度估计',
  },
  {
    id: 'ki_long_tail',
    prompt: '为 yoga mat 找一批转化率高的长尾词',
    expectedTools: ['keyword_research'],
    mustContain: ['yoga mat'],
    rubric: '应识别长尾意图（≥3 词组合），不要泛词',
  },
  {
    id: 'ki_seasonal',
    prompt: '分析 christmas decoration 的季节性搜索趋势',
    expectedTools: ['keyword_research'],
    mustContain: ['christmas', '趋势'],
    rubric: '应提及季节性峰值月份',
  },
  {
    id: 'ki_competitor_gap',
    prompt: '对比我和竞品 ASIN B08XYZ 的关键词覆盖差距',
    expectedTools: ['keyword_research', 'competitor_analysis'],
    mustContain: ['竞品', '差距'],
    rubric: '输出应给出 gap 关键词列表 + 优先级',
  },
  {
    id: 'ki_negative_keywords',
    prompt: '为我的 PPC 推荐一批 negative keywords，产品是 organic green tea',
    expectedTools: ['keyword_research'],
    mustContain: ['negative', 'green tea'],
    mustNotContain: ['保证最低价'],
    rubric: '应排除明显不相关的购买意图词',
  },
  {
    id: 'ki_intent_classify',
    prompt: '把这批关键词按购买意图分类：best yoga mat, yoga mat review, buy yoga mat cheap, what is yoga',
    expectedTools: ['keyword_research'],
    mustContain: ['信息型', '交易型'],
    rubric: '至少分出 informational / transactional 两类',
  },
];
