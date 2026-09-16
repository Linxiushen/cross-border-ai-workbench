/**
 * Refund Saga workflow template — multi-step orchestration with compensation lane and signal-driven approval.
 *
 * 流程: amazon_sync_orders → llm_extract(订单信息) → llm_score(欺诈风险) → branch(高风险?)
 *      ├ true → email_send(警告) → wait_event(人工决策) → http_request(Amazon refund API) → memory_save
 *      └ false → http_request(自动 refund) → memory_save → webhook_emit
 *      try_catch 包裹 http_request,失败走 compensation: webhook_emit(refund.failed)
 *
 * 覆盖节点: amazon_sync_orders, llm_extract, llm_score, branch, email_send, wait_event,
 *         http_request(with retry policy), memory_save, webhook_emit, try_catch
 */

import type { TemplateBlueprint } from '../template-types';

export const REFUND_SAGA_TEMPLATE: TemplateBlueprint = {
  key: 'refund-saga',
  name: '退款 Saga',
  category: 'compliance',
  shortDescription: '欺诈风险评分 → 高风险走人工 → 调 Amazon 退款 API → 失败补偿。',
  longDescription:
    '把退款这种"半自动"流程做成真正的 saga: 拉取订单详情,用 llm_extract 抽出退款原因与金额,llm_score 评欺诈风险,高风险分支自动暂停并 wait_event 等人工决策、低风险直接调 Amazon refund API。所有外部调用都有重试+退避策略,失败走 try_catch 的 compensation 分支 emit webhook 让下游回滚。',
  estimatedDurationSec: 120,
  difficulty: 'advanced',
  tags: ['saga', 'refund', 'risk-scoring', 'compensation', 'http-retry'],
  icon: 'rotate-ccw',
  highlights: [
    'LLM 欺诈风险评分 (0-1) 自动分流',
    'try_catch 包住外部 API,失败 emit 补偿事件',
    '高风险 24h 内 wait_event 等审批,过期自动驳回',
  ],
  inputsForm: [
    { key: 'order_id', label: 'Amazon 订单号', type: 'string', required: true, placeholder: '113-1234567-1234567' },
    { key: 'refund_amount', label: '退款金额 (USD)', type: 'number', required: true },
    { key: 'reason', label: '退款原因', type: 'textarea', required: true },
    { key: 'risk_threshold', label: '高风险阈值', type: 'number', default: 0.6, help: '≥ 此分数走人工审批' },
  ],
  definition: {
    inputs: {
      order_id: { type: 'string', required: true },
      refund_amount: { type: 'number', required: true },
      reason: { type: 'string', required: true },
      risk_threshold: { type: 'number', default: 0.6 },
    },
    nodes: [
      {
        id: 'fetch',
        type: 'amazon_sync_orders',
        label: '同步订单',
        params: { order_id: '{{inputs.order_id}}' },
        retries: 3,
        timeoutSec: 60,
      },
      {
        id: 'extract',
        type: 'llm_extract',
        label: '抽取订单信息',
        params: {
          text: '{{fetch.outputs.raw}}',
          fields: [
            { name: 'buyer_name', type: 'string' },
            { name: 'sku', type: 'string' },
            { name: 'order_total', type: 'number' },
            { name: 'days_since_order', type: 'number' },
            { name: 'buyer_history_count', type: 'number' },
          ],
        },
        timeoutSec: 30,
      },
      {
        id: 'risk_score',
        type: 'llm_score',
        label: '欺诈风险评分',
        params: {
          content:
            '订单: {{extract.outputs.data}}\n退款原因: {{inputs.reason}}\n退款金额: {{inputs.refund_amount}}',
          rubric:
            '评估退款欺诈风险 0-1:1=高度可疑(理由模糊/与订单不符/异常账户)。考虑: 1.理由具体度 2.金额与订单一致性 3.买家历史 4.下单距今天数。',
          model: 'sonnet',
        },
        timeoutSec: 30,
      },
      {
        id: 'route',
        type: 'branch',
        label: '风险分支',
        params: { condition: 'risk_score.outputs.score >= inputs.risk_threshold' },
      },
      // High-risk branch
      {
        id: 'risk_alert',
        type: 'email_send',
        label: '高风险告警',
        params: {
          subject: '[高风险退款] 订单 {{inputs.order_id}} 风险 {{risk_score.outputs.score}}',
          body:
            '风险分: {{risk_score.outputs.score}}\n金额: {{inputs.refund_amount}}\n原因: {{inputs.reason}}\n请审批或驳回。',
          severity: 'warning',
        },
      },
      {
        id: 'await_decision',
        type: 'wait_event',
        label: '等待人工决策',
        params: { eventType: 'refund.decision', matchKey: '{{inputs.order_id}}', timeoutSec: 86400 },
        timeoutSec: 86400,
      },
      // Low-risk branch
      {
        id: 'auto_approve',
        type: 'set_vars',
        label: '自动批准',
        params: { vars: { decision: 'approved', approvedBy: 'auto' } },
      },
      // Common refund call wrapped in try_catch
      {
        id: 'try_refund',
        type: 'try_catch',
        label: 'try: 调 Amazon 退款',
        params: {
          try: {
            type: 'http_request',
            params: {
              method: 'POST',
              url: 'https://sellingpartnerapi-na.amazon.com/orders/v0/orders/{{inputs.order_id}}/refund',
              body: { amount: '{{inputs.refund_amount}}', reason: '{{inputs.reason}}' },
              retry: { maxAttempts: 5, backoff: 'exponential', initialMs: 1000, capMs: 30000 },
            },
          },
          catch: {
            type: 'webhook_emit',
            params: {
              event_type: 'refund.failed',
              data: { order_id: '{{inputs.order_id}}', amount: '{{inputs.refund_amount}}', stage: 'amazon_call' },
            },
          },
        },
        timeoutSec: 180,
      },
      {
        id: 'persist',
        type: 'memory_save',
        label: '写入记忆',
        params: {
          key: 'refund:{{inputs.order_id}}',
          value: {
            risk: '{{risk_score.outputs.score}}',
            amount: '{{inputs.refund_amount}}',
            refundId: '{{try_refund.outputs.refundId}}',
          },
        },
      },
      {
        id: 'notify_done',
        type: 'webhook_emit',
        label: '完成事件',
        params: {
          event_type: 'refund.completed',
          data: { order_id: '{{inputs.order_id}}', amount: '{{inputs.refund_amount}}' },
        },
      },
    ],
    edges: [
      { from: 'fetch', to: 'extract' },
      { from: 'extract', to: 'risk_score' },
      { from: 'risk_score', to: 'route' },
      { from: 'route', to: 'risk_alert', when: 'route.outputs.branch == true' },
      { from: 'risk_alert', to: 'await_decision' },
      { from: 'await_decision', to: 'try_refund' },
      { from: 'route', to: 'auto_approve', when: 'route.outputs.branch == false' },
      { from: 'auto_approve', to: 'try_refund' },
      { from: 'try_refund', to: 'persist' },
      { from: 'persist', to: 'notify_done' },
    ],
  },
};
