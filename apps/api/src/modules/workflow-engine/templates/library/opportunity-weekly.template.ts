/**
 * Opportunity Weekly — weekly opportunity scan + ranking + executive summary.
 *
 * 流程: opportunity_scan → filter(分数 ≥ 阈值) → aggregate(按类目) → llm_score(每类商业潜力)
 *      → map_expr(合成最终分) → summarize(执行摘要) → email_send(VP) → memory_save
 *
 * 覆盖节点: opportunity_scan, filter, aggregate, llm_score, map_expr, summarize, email_send, memory_save
 */

import type { TemplateBlueprint } from '../template-types';

export const OPPORTUNITY_WEEKLY_TEMPLATE: TemplateBlueprint = {
  key: 'opportunity-weekly',
  name: '选品周报',
  category: 'opportunity',
  shortDescription: '机会扫描 → 按类目聚合 → AI 评商业潜力 → VP 收摘要邮件。',
  longDescription:
    '每周一 06:00 自动跑: 调 opportunity_scan 7 轴评分扫一遍候选词,filter 拉出 top 50,aggregate 按类目聚类,llm_score 给每个类目打"商业潜力分"(竞争/利润/季节性/差异化空间),map_expr 把扫描分 + 商业潜力分按权重合成最终分,summarize 写一份 300 字执行摘要,email_send 发 VP / 类目经理 + memory_save 留档比较周环比变化。',
  estimatedDurationSec: 360,
  difficulty: 'advanced',
  tags: ['opportunity', 'weekly', 'ranking', 'executive-summary'],
  icon: 'compass',
  highlights: [
    '6 轴 opportunity score + LLM 商业潜力评 → 合成榜',
    '执行摘要 300 字直接发 VP',
    '每周存档,memory 里能查历史走势',
  ],
  inputsForm: [
    { key: 'category_seed', label: '类目种子词', type: 'string', required: true, placeholder: '例: kitchen gadgets' },
    { key: 'marketplace', label: '站点', type: 'select', options: ['US', 'UK', 'DE', 'JP'], default: 'US' },
    { key: 'min_score', label: '最低分阈值', type: 'number', default: 0.55 },
    { key: 'vp_email', label: 'VP 邮箱', type: 'string', required: true },
  ],
  definition: {
    inputs: {
      category_seed: { type: 'string', required: true },
      marketplace: { type: 'string', default: 'US' },
      min_score: { type: 'number', default: 0.55 },
      vp_email: { type: 'string', required: true },
    },
    nodes: [
      {
        id: 'scan',
        type: 'opportunity_scan',
        label: '机会扫描',
        params: { seed: '{{inputs.category_seed}}', marketplace: '{{inputs.marketplace}}', max_results: 200 },
        retries: 1,
        timeoutSec: 300,
      },
      {
        id: 'shortlist',
        type: 'filter',
        label: '取高分',
        params: { array: '{{scan.outputs.candidates}}', predicate: 'item.score >= inputs.min_score' },
      },
      {
        id: 'by_cat',
        type: 'aggregate',
        label: '按类目聚合',
        params: { array: '{{shortlist.outputs.items}}', op: 'group_by', key: 'item.category' },
      },
      {
        id: 'biz_score',
        type: 'parallel_map',
        label: '类目商业潜力',
        params: {
          array: '{{by_cat.outputs.groups}}',
          concurrency: 6,
          child: {
            type: 'llm_score',
            params: {
              content: 'item.category + " 候选: " + item.items_summary',
              rubric:
                '4 维度打 0-1: 1.竞争烈度(低=高分) 2.毛利空间 3.季节性(全年=高分) 4.差异化空间。综合分=平均。',
              model: 'sonnet',
            },
          },
        },
        timeoutSec: 240,
      },
      {
        id: 'final_rank',
        type: 'map_expr',
        label: '合成最终分',
        params: {
          array: '{{biz_score.outputs.items}}',
          expr:
            '{ category: item.category, scan_avg: item.scan_avg, biz: item.biz_score, final: 0.6 * item.scan_avg + 0.4 * item.biz_score, top_keywords: item.top_keywords }',
        },
      },
      {
        id: 'sort_top',
        type: 'aggregate',
        label: 'Top 5 类目',
        params: { array: '{{final_rank.outputs.items}}', op: 'top_n', key: 'item.final', n: 5 },
      },
      {
        id: 'recap',
        type: 'summarize',
        label: '执行摘要',
        params: {
          text:
            '本周机会榜 Top5: {{sort_top.outputs.items}}\n类目分布: {{by_cat.outputs.groups}}',
          maxWords: 300,
          model: 'sonnet',
          style: '执行向: 一段 1 句话结论 / Top3 类目动作建议 / 风险提醒 / 下一步',
        },
        timeoutSec: 60,
      },
      {
        id: 'email_vp',
        type: 'email_send',
        label: '发 VP',
        params: {
          to_email: '{{inputs.vp_email}}',
          subject: '[选品周报 {{run.startedAt}}] {{inputs.category_seed}} 机会 Top5',
          body: '{{recap.outputs.summary}}\n\n附详细榜: {{sort_top.outputs.items}}',
          severity: 'info',
        },
        continueOnError: true,
      },
      {
        id: 'archive',
        type: 'memory_save',
        label: '存档',
        params: {
          key: 'opp:weekly:{{inputs.category_seed}}:{{run.startedAt}}',
          value: { top: '{{sort_top.outputs.items}}', summary: '{{recap.outputs.summary}}' },
        },
      },
    ],
    edges: [
      { from: 'scan', to: 'shortlist' },
      { from: 'shortlist', to: 'by_cat' },
      { from: 'by_cat', to: 'biz_score' },
      { from: 'biz_score', to: 'final_rank' },
      { from: 'final_rank', to: 'sort_top' },
      { from: 'sort_top', to: 'recap' },
      { from: 'recap', to: 'email_vp' },
      { from: 'email_vp', to: 'archive' },
    ],
  },
};
