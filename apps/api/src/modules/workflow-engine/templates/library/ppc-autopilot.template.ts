/**
 * PPC Autopilot — periodic optimization loop driven by goal + agent reasoning.
 *
 * 流程: amazon_sync_orders → amazon_pull_report(广告报表) → llm_extract(指标) → set_vars(KPI)
 *      → branch(超 ACOS 上限?)
 *        ├ true → ppc_autopilot_tick(降出价) → reflect(自评) → memory_save
 *        └ false → ppc_autopilot_tick(微调) → memory_save
 *      → webhook_emit
 *
 * 覆盖节点: amazon_sync_orders, amazon_pull_report, llm_extract, set_vars, branch,
 *         ppc_autopilot_tick, reflect, memory_save, webhook_emit
 */

import type { TemplateBlueprint } from '../template-types';

export const PPC_AUTOPILOT_TEMPLATE: TemplateBlueprint = {
  key: 'ppc-autopilot',
  name: 'PPC 自动驾驶',
  category: 'ppc',
  shortDescription: '拉报表 → 抽 KPI → 超 ACOS 自动降价 → Reflexion 反思 → 写入记忆。',
  longDescription:
    '把 PPC 调优做成自动驾驶: 每日拉广告报表,llm_extract 抽出 ACOS/CTR/CPC,与目标对比,超阈值就调用 ppc_autopilot_tick(降出价/暂停低效词),reflect 节点对本轮决策做 Reflexion 自省并保留 lessons-learned 到 user_memory,下一轮自动学习。CRON 驱动,默认每日 03:00 UTC 跑。',
  estimatedDurationSec: 180,
  difficulty: 'advanced',
  tags: ['ppc', 'cron', 'agentic', 'reflexion', 'autopilot'],
  icon: 'gauge',
  highlights: [
    '每日 cron 跑;每次决策都过 Reflexion 自省',
    '超 ACOS 上限自动降出价 + 暂停低效关键词',
    '把"教训"写回 memory,下一轮 prompt 自动带上',
  ],
  inputsForm: [
    { key: 'campaign_id', label: '广告活动 ID', type: 'string', required: true },
    { key: 'target_acos', label: '目标 ACOS (%)', type: 'number', default: 25 },
    { key: 'max_acos', label: '最大 ACOS (%)', type: 'number', default: 40 },
    { key: 'daily_budget', label: '日预算 (USD)', type: 'number', default: 100 },
  ],
  definition: {
    inputs: {
      campaign_id: { type: 'string', required: true },
      target_acos: { type: 'number', default: 25 },
      max_acos: { type: 'number', default: 40 },
      daily_budget: { type: 'number', default: 100 },
    },
    nodes: [
      {
        id: 'recall',
        type: 'knowledge_search',
        label: '回忆上次教训',
        params: { query: 'ppc lessons campaign {{inputs.campaign_id}}', top_k: 3 },
        continueOnError: true,
        timeoutSec: 20,
      },
      {
        id: 'orders',
        type: 'amazon_sync_orders',
        label: '同步订单',
        params: { lookback_days: 7 },
        retries: 2,
        timeoutSec: 90,
      },
      {
        id: 'report',
        type: 'amazon_pull_report',
        label: '拉广告报表',
        params: { report_type: 'ADVERTISING_PERFORMANCE', campaign_id: '{{inputs.campaign_id}}', lookback_days: 7 },
        retries: 3,
        timeoutSec: 120,
      },
      {
        id: 'extract',
        type: 'llm_extract',
        label: '抽取 KPI',
        params: {
          text: '{{report.outputs.csv}}',
          fields: [
            { name: 'spend_7d', type: 'number' },
            { name: 'sales_7d', type: 'number' },
            { name: 'acos', type: 'number' },
            { name: 'ctr', type: 'number' },
            { name: 'cpc_avg', type: 'number' },
            { name: 'top_keywords', type: 'array' },
            { name: 'worst_keywords', type: 'array' },
          ],
        },
        timeoutSec: 45,
      },
      {
        id: 'kpi',
        type: 'set_vars',
        label: '汇总 KPI',
        params: {
          vars: {
            current_acos: 'extract.outputs.data.acos',
            over_target: 'extract.outputs.data.acos > inputs.target_acos',
            over_max: 'extract.outputs.data.acos > inputs.max_acos',
            efficiency: 'extract.outputs.data.sales_7d / extract.outputs.data.spend_7d',
          },
        },
      },
      {
        id: 'route',
        type: 'branch',
        label: '超上限?',
        params: { condition: 'kpi.outputs.over_max == true' },
      },
      {
        id: 'tick_emergency',
        type: 'ppc_autopilot_tick',
        label: '紧急降价',
        params: {
          campaign_id: '{{inputs.campaign_id}}',
          action: 'reduce_bids',
          reduction_pct: 30,
          pause_worst: true,
          worst_keywords: '{{extract.outputs.data.worst_keywords}}',
        },
        retries: 2,
        timeoutSec: 60,
      },
      {
        id: 'tick_tune',
        type: 'ppc_autopilot_tick',
        label: '常规微调',
        params: {
          campaign_id: '{{inputs.campaign_id}}',
          action: 'rebalance',
          target_acos: '{{inputs.target_acos}}',
          current_acos: '{{kpi.outputs.current_acos}}',
        },
        retries: 2,
        timeoutSec: 60,
      },
      {
        id: 'reflect',
        type: 'reflect',
        label: '决策反思',
        params: {
          subject:
            '本轮决策: 当前 ACOS {{kpi.outputs.current_acos}}, 目标 {{inputs.target_acos}}, 上限 {{inputs.max_acos}}。\n采取动作: {{route.outputs.branch ? "紧急降价30%+暂停低效词" : "常规微调"}}\n报表摘要: {{extract.outputs.data}}',
          rubric: '判断本轮决策是否合理、有无遗漏(例如季节性、广告位、否定词),给 3 条 lessons-learned。',
          model: 'sonnet',
        },
        timeoutSec: 45,
      },
      {
        id: 'persist',
        type: 'memory_save',
        label: '存储教训',
        params: {
          key: 'ppc:lessons:{{inputs.campaign_id}}:{{run.startedAt}}',
          value: {
            acos: '{{kpi.outputs.current_acos}}',
            action: '{{route.outputs.branch}}',
            lessons: '{{reflect.outputs.revision}}',
          },
        },
      },
      {
        id: 'notify',
        type: 'webhook_emit',
        label: '通知 dashboard',
        params: {
          event_type: 'ppc.tick.completed',
          data: {
            campaign_id: '{{inputs.campaign_id}}',
            acos: '{{kpi.outputs.current_acos}}',
            adjusted: '{{route.outputs.branch}}',
          },
        },
      },
    ],
    edges: [
      { from: 'recall', to: 'orders' },
      { from: 'orders', to: 'report' },
      { from: 'report', to: 'extract' },
      { from: 'extract', to: 'kpi' },
      { from: 'kpi', to: 'route' },
      { from: 'route', to: 'tick_emergency', when: 'route.outputs.branch == true' },
      { from: 'route', to: 'tick_tune', when: 'route.outputs.branch == false' },
      { from: 'tick_emergency', to: 'reflect' },
      { from: 'tick_tune', to: 'reflect' },
      { from: 'reflect', to: 'persist' },
      { from: 'persist', to: 'notify' },
    ],
  },
};
