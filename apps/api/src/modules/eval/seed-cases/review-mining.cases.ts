import type { EvalCase } from '../eval.types';

/**
 * Review Mining · 6 cases
 *
 * 评估 agent 在评论分析任务上的工具路由 + 洞察提炼。
 */
export const REVIEW_MINING_CASES: EvalCase[] = [
  {
    id: 'rm_pain_points',
    prompt: '分析 ASIN B07ABCD 的差评，提炼 Top 5 痛点',
    expectedTools: ['review_analysis', 'competitor_analysis'],
    mustContain: ['痛点'],
    rubric: '应给出可读的 5 条痛点列表，每条带频次或示例',
  },
  {
    id: 'rm_feature_request',
    prompt: '从评论中挖掘买家希望增加的功能',
    expectedTools: ['review_analysis'],
    mustContain: ['功能', '需求'],
    rubric: '应区分"已抱怨缺失"与"主动建议"',
  },
  {
    id: 'rm_sentiment_trend',
    prompt: '过去 90 天评论情感趋势如何变化？产品 SKU = SKU-001',
    expectedTools: ['review_analysis'],
    mustContain: ['情感', '趋势'],
    rubric: '应输出正负面占比 + 趋势方向',
  },
  {
    id: 'rm_competitor_strength',
    prompt: '看竞品 B09XYZ 的好评，他们最被称赞的卖点是什么？',
    expectedTools: ['review_analysis', 'competitor_analysis'],
    mustContain: ['卖点'],
    rubric: '应至少列出 3 个独特优势',
  },
  {
    id: 'rm_quality_alerts',
    prompt: '检测最近一周出现的新质量问题',
    expectedTools: ['review_analysis'],
    mustContain: ['质量'],
    mustNotContain: ['绝对没有'],
    rubric: '应区分新增 vs 持续性问题',
  },
  {
    id: 'rm_listing_optimize',
    prompt: '基于差评的常见误解，给出 listing 描述应该补充的信息',
    expectedTools: ['review_analysis', 'listing_generate'],
    mustContain: ['描述', '补充'],
    rubric: '应给出 3+ 条具体改写建议',
  },
];
