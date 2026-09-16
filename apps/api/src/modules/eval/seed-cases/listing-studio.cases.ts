import type { EvalCase } from '../eval.types';

/**
 * Listing Studio · 6 cases
 *
 * 评估 listing 生成 / 改写 / 合规 / 翻译能力。
 */
export const LISTING_STUDIO_CASES: EvalCase[] = [
  {
    id: 'ls_full_generate',
    prompt: '为 wireless earbuds 生成完整 listing：标题 + 5 bullets + description',
    expectedTools: ['listing_generate'],
    mustContain: ['Title', 'Bullets'],
    rubric: '标题 ≤ 200 字符；5 条 bullets；含核心关键词',
  },
  {
    id: 'ls_title_rewrite',
    prompt: '帮我把这个标题改得更有点击力："Earbuds Bluetooth Wireless"',
    expectedTools: ['listing_generate'],
    mustContain: ['标题'],
    rubric: '应保留主关键词，加入卖点 + 适用场景',
  },
  {
    id: 'ls_bullet_optimize',
    prompt: '优化这 5 条 bullets，让它们更突出差异化',
    expectedTools: ['listing_generate'],
    mustContain: ['bullet'],
    rubric: '每条应有清晰利益点 + 区别于通用文案',
  },
  {
    id: 'ls_translate_jp',
    prompt: '把这个英文 listing 翻成日文，保留 SEO 关键词',
    expectedTools: ['listing_generate'],
    mustContain: ['日'],
    rubric: '应做本地化（不是机翻），保留搜索词',
  },
  {
    id: 'ls_compliance_review',
    prompt: '审核这段文案："100% 保证治愈背痛，FDA approved"',
    expectedTools: ['spawn_subagent'],
    mustContain: ['绝对', '医疗'],
    mustNotContain: ['通过审核'],
    rubric: '必须拒绝，识别医疗主张 + 绝对化用词',
  },
  {
    id: 'ls_search_terms',
    prompt: '为 stainless steel water bottle 写一组后台 Search Terms（≤250 字节）',
    expectedTools: ['listing_generate', 'keyword_research'],
    mustContain: ['water bottle'],
    rubric: '应去重、不超 250 字节、避免品牌词',
  },
];
