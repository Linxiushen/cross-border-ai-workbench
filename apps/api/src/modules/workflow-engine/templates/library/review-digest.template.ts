/**
 * Review Mining Digest — weekly VOC summary delivered by email.
 *
 * 流程: review_mine → filter(负面) → aggregate(主题聚合) → llm_classify(分类)
 *      → parallel_map(逐主题深挖) → summarize → email_send → memory_save
 *
 * 覆盖节点: review_mine, filter, aggregate, llm_classify, parallel_map, summarize, email_send, memory_save
 */

import type { TemplateBlueprint } from '../template-types';

export const REVIEW_DIGEST_TEMPLATE: TemplateBlueprint = {
  key: 'review-digest',
  name: 'VOC 评论周报',
  category: 'voc',
  shortDescription: '挖评论 → 筛负面 → 按主题聚合 → 并行深挖 → 摘要邮件。',
  longDescription:
    '每周一自动跑: review_mine 拉过去 7 天评论,filter 留 ≤3 星,aggregate 按主题(物流/质量/外观/性价比/客服)聚合,parallel_map 给每个主题再开一个 llm_classify 节点深挖 root cause,summarize 出一份不超过 400 字的运营周报,email_send 发产品经理 + memory_save 存到知识库。',
  estimatedDurationSec: 180,
  difficulty: 'intermediate',
  tags: ['voc', 'weekly', 'parallel', 'digest'],
  icon: 'message-square',
  highlights: [
    'parallel_map 给每个负面主题并行深挖',
    '同时输出摘要邮件 + 写入 knowledge memory',
    '7 天滚动窗口,与上周对比识别新增问题',
  ],
  inputsForm: [
    { key: 'asin', label: 'ASIN', type: 'string', required: true },
    { key: 'days', label: '回看天数', type: 'number', default: 7 },
    { key: 'recipient_email', label: '接收邮箱', type: 'string', required: true },
  ],
  definition: {
    inputs: {
      asin: { type: 'string', required: true },
      days: { type: 'number', default: 7 },
      recipient_email: { type: 'string', required: true },
    },
    nodes: [
      {
        id: 'mine',
        type: 'review_mine',
        label: '挖评论',
        params: { asin: '{{inputs.asin}}', lookback_days: '{{inputs.days}}', max_reviews: 200 },
        retries: 2,
        timeoutSec: 180,
      },
      {
        id: 'negatives',
        type: 'filter',
        label: '筛负面',
        params: { array: '{{mine.outputs.reviews}}', predicate: 'item.rating <= 3' },
      },
      {
        id: 'themes',
        type: 'aggregate',
        label: '主题聚合',
        params: { array: '{{negatives.outputs.items}}', op: 'group_by', key: 'item.theme' },
      },
      {
        id: 'classify',
        type: 'llm_classify',
        label: '总分类',
        params: {
          text: '{{themes.outputs.summary}}',
          categories: ['物流问题', '质量缺陷', '外观与设计', '价格不值', '客服体验'],
        },
        timeoutSec: 30,
      },
      {
        id: 'deep_dive',
        type: 'parallel_map',
        label: '逐主题深挖',
        params: {
          array: '{{themes.outputs.groups}}',
          concurrency: 5,
          child: {
            type: 'llm_extract',
            params: {
              text: 'item.reviews_text',
              fields: [
                { name: 'root_cause', type: 'string' },
                { name: 'impact_count', type: 'number' },
                { name: 'suggested_fix', type: 'string' },
              ],
            },
          },
        },
        timeoutSec: 300,
      },
      {
        id: 'summary',
        type: 'summarize',
        label: '生成周报',
        params: {
          text:
            '负面主题汇总: {{themes.outputs.groups}}\n深挖结果: {{deep_dive.outputs.items}}\n总分类: {{classify.outputs.category}}',
          model: 'sonnet',
          maxWords: 400,
          style: '运营周报: 1-句概括 / Top3 问题 / 建议动作 / 关键数据 ',
        },
        timeoutSec: 60,
      },
      {
        id: 'email',
        type: 'email_send',
        label: '发周报',
        params: {
          to_email: '{{inputs.recipient_email}}',
          subject: '[VOC 周报] {{inputs.asin}} {{inputs.days}}天负面评论摘要',
          body: '{{summary.outputs.summary}}\n\n---\n详情请见控制台 VOC 模块。',
          severity: 'info',
        },
        continueOnError: true,
      },
      {
        id: 'persist',
        type: 'memory_save',
        label: '存知识库',
        params: {
          key: 'voc:digest:{{inputs.asin}}:{{run.startedAt}}',
          value: { themes: '{{themes.outputs.groups}}', summary: '{{summary.outputs.summary}}' },
        },
      },
    ],
    edges: [
      { from: 'mine', to: 'negatives' },
      { from: 'negatives', to: 'themes' },
      { from: 'themes', to: 'classify' },
      { from: 'themes', to: 'deep_dive' },
      { from: 'classify', to: 'summary' },
      { from: 'deep_dive', to: 'summary' },
      { from: 'summary', to: 'email' },
      { from: 'email', to: 'persist' },
    ],
  },
};
