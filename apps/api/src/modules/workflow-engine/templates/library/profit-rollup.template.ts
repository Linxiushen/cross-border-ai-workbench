/**
 * Profit Pulse rollup — nightly rollup with anomaly detection + DM-to-finance.
 *
 * 流程: profit_rollup → aggregate(stats) → llm_score(异常程度) → branch(异常?)
 *   ├ true → llm_extract(根因抽取) → email_send(Finance) → webhook_emit
 *   └ false → memory_save (静默存档)
 *
 * 覆盖节点: profit_rollup, aggregate(stats), llm_score, branch, llm_extract, email_send, memory_save, webhook_emit
 */

import type { TemplateBlueprint } from '../template-types';

export const PROFIT_ROLLUP_TEMPLATE: TemplateBlueprint = {
  key: 'profit-rollup',
  name: '利润快照夜跑',
  category: 'profit',
  shortDescription: '夜间利润 rollup → AI 检测异常 → 异常时直接告警 Finance。',
  longDescription:
    '每天 00:30 UTC 自动跑: profit_rollup 算各 ASIN 当日毛利,aggregate stats 出均值/方差/分位,llm_score 评本日异常程度(0=正常 1=极端), 0.7+ 走异常分支: llm_extract 抽出最异常 Top5 ASIN 与可能根因(广告/退款/汇率/单成本上升),email_send 通知 Finance + webhook_emit 让风控接管;正常则静默 memory_save 存档。',
  estimatedDurationSec: 90,
  difficulty: 'intermediate',
  tags: ['profit', 'anomaly-detection', 'cron', 'finance'],
  icon: 'trending-up',
  highlights: [
    'AI 检测异常 → 0.7+ 自动告警',
    '异常时抽出 Top5 ASIN + 可能根因',
    '正常天静默存档,不打扰',
  ],
  inputsForm: [
    { key: 'finance_email', label: 'Finance 邮箱', type: 'string', required: true },
    { key: 'anomaly_threshold', label: '异常阈值 (0-1)', type: 'number', default: 0.7 },
  ],
  definition: {
    inputs: {
      finance_email: { type: 'string', required: true },
      anomaly_threshold: { type: 'number', default: 0.7 },
    },
    nodes: [
      {
        id: 'rollup',
        type: 'profit_rollup',
        label: '利润 rollup',
        params: { period: 'daily' },
        retries: 2,
        timeoutSec: 180,
      },
      {
        id: 'stats',
        type: 'aggregate',
        label: '统计分布',
        params: { array: '{{rollup.outputs.daily}}', op: 'stats', key: 'item.gross_margin' },
      },
      {
        id: 'detect',
        type: 'llm_score',
        label: '异常打分',
        params: {
          content:
            '今日毛利分布: {{stats.outputs.stats}}\n样本: {{rollup.outputs.daily}}\n历史 7 天均值供参考(如有)。',
          rubric:
            '0-1 评估今日利润是否异常: 0=完全在历史 1σ 内;1=多个 ASIN 利润跌入 -3σ 或正负翻转。考虑分布 + 个别极端值。',
          model: 'sonnet',
        },
        timeoutSec: 30,
      },
      {
        id: 'route',
        type: 'branch',
        label: '异常分支',
        params: { condition: 'detect.outputs.score >= inputs.anomaly_threshold' },
      },
      {
        id: 'root_cause',
        type: 'llm_extract',
        label: '抽根因',
        params: {
          text:
            '今日 rollup: {{rollup.outputs.daily}}\nstats: {{stats.outputs.stats}}\n异常分: {{detect.outputs.score}}',
          fields: [
            { name: 'worst_asins', type: 'array', description: '[{asin, margin, delta}]' },
            { name: 'likely_causes', type: 'array', description: '可能根因列表 (广告/退款/汇率/单成本/促销)' },
            { name: 'recommended_actions', type: 'array' },
          ],
          model: 'sonnet',
        },
        timeoutSec: 60,
      },
      {
        id: 'alert',
        type: 'email_send',
        label: '告警 Finance',
        params: {
          to_email: '{{inputs.finance_email}}',
          subject: '[利润异常] 异常分 {{detect.outputs.score}} - {{run.startedAt}}',
          body:
            '异常分: {{detect.outputs.score}}\n\nTop5 异常 ASIN:\n{{root_cause.outputs.data.worst_asins}}\n\n可能原因:\n{{root_cause.outputs.data.likely_causes}}\n\n建议动作:\n{{root_cause.outputs.data.recommended_actions}}',
          severity: 'critical',
        },
      },
      {
        id: 'forward_risk',
        type: 'webhook_emit',
        label: '通知风控',
        params: {
          event_type: 'profit.anomaly',
          data: { score: '{{detect.outputs.score}}', detail: '{{root_cause.outputs.data}}' },
        },
      },
      {
        id: 'silent_archive',
        type: 'memory_save',
        label: '静默存档',
        params: {
          key: 'profit:daily:{{run.startedAt}}',
          value: { stats: '{{stats.outputs.stats}}', anomaly: '{{detect.outputs.score}}' },
        },
      },
    ],
    edges: [
      { from: 'rollup', to: 'stats' },
      { from: 'stats', to: 'detect' },
      { from: 'detect', to: 'route' },
      { from: 'route', to: 'root_cause', when: 'route.outputs.branch == true' },
      { from: 'root_cause', to: 'alert' },
      { from: 'alert', to: 'forward_risk' },
      { from: 'route', to: 'silent_archive', when: 'route.outputs.branch == false' },
    ],
  },
};
