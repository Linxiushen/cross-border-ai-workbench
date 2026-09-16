/**
 * MAP enforcement — daily scrape competitor pricing and trigger cease-and-desist email when violations found.
 *
 * 流程: http_request(竞品价格 scrape) → llm_extract(价格列表) → filter(< MAP)
 *      → llm_classify(违规类型) → switch(渠道) → email_send / webhook_emit
 *      → memory_save (违规历史)
 *
 * 覆盖节点: http_request, llm_extract, filter, llm_classify, switch, email_send, webhook_emit, memory_save
 */

import type { TemplateBlueprint } from '../template-types';

export const MAP_ENFORCEMENT_TEMPLATE: TemplateBlueprint = {
  key: 'map-enforcement',
  name: 'MAP 价格守护',
  category: 'compliance',
  shortDescription: '抓竞品价格 → 低于 MAP 自动发律师函 → 按渠道分流。',
  longDescription:
    '每天 09:00 跑: http_request 抓你跟踪的渠道页面,llm_extract 抽出商品 + 当前价格,filter 出低于 MAP 的违规链接,llm_classify 判定违规严重程度(轻微 / 严重 / 恶意),switch 按渠道路由: 亚马逊走 amazon_violation 申诉、独立站走 cease_letter 邮件、社交渠道走 social_takedown webhook,所有违规历史 memory_save 留证据链。',
  estimatedDurationSec: 180,
  difficulty: 'intermediate',
  tags: ['map', 'pricing', 'compliance', 'switch'],
  icon: 'shield-alert',
  highlights: [
    'switch 按渠道分流 → 不同处置流程',
    '完整违规历史 memory,可起诉时调档',
    '严重违规走 critical 告警,轻微违规仅记录',
  ],
  inputsForm: [
    { key: 'asin', label: '产品 ASIN / SKU', type: 'string', required: true },
    { key: 'map_price', label: 'MAP 最低售价 (USD)', type: 'number', required: true },
    { key: 'tracking_urls', label: '抓取 URL (一行一个)', type: 'textarea', required: true },
    { key: 'legal_email', label: '法务邮箱', type: 'string', required: true },
  ],
  definition: {
    inputs: {
      asin: { type: 'string', required: true },
      map_price: { type: 'number', required: true },
      tracking_urls: { type: 'string', required: true, description: '一行一个 URL' },
      legal_email: { type: 'string', required: true },
    },
    nodes: [
      {
        id: 'parse_urls',
        type: 'set_vars',
        label: '拆分 URL',
        params: { vars: { urls: 'inputs.tracking_urls.split("\\n").filter(u => u.length > 0)' } },
      },
      {
        id: 'scrape',
        type: 'parallel_map',
        label: '并行抓页面',
        params: {
          array: '{{parse_urls.outputs.urls}}',
          concurrency: 6,
          child: {
            type: 'http_request',
            params: {
              method: 'GET',
              url: 'item',
              timeoutMs: 15000,
              retry: { maxAttempts: 2, backoff: 'exponential', initialMs: 1000 },
            },
          },
        },
        timeoutSec: 180,
      },
      {
        id: 'extract',
        type: 'llm_extract',
        label: '抽价格',
        params: {
          text: '{{scrape.outputs.items}}',
          fields: [
            { name: 'listings', type: 'array', description: '[{url, seller, channel, price_usd, currency, in_stock}]' },
          ],
          model: 'sonnet',
        },
        timeoutSec: 60,
      },
      {
        id: 'violations',
        type: 'filter',
        label: '筛违规',
        params: { array: '{{extract.outputs.data.listings}}', predicate: 'item.price_usd < inputs.map_price' },
      },
      {
        id: 'severity',
        type: 'llm_classify',
        label: '违规分级',
        params: {
          text: '{{violations.outputs.items}}',
          categories: ['轻微 (低于 5%)', '严重 (5-15%)', '恶意 (>15% 或刷低价)'],
          instruction: '按违规金额比例 + 卖家历史综合判断。返回单个最匹配类别。',
        },
        timeoutSec: 30,
      },
      {
        id: 'route_channel',
        type: 'switch',
        label: '按渠道分流',
        params: {
          expr:
            'violations.outputs.items.length > 0 ? violations.outputs.items[0].channel : "none"',
          cases: ['amazon', 'shopify', 'tiktok', 'social', 'none'],
        },
      },
      {
        id: 'amazon_violation',
        type: 'webhook_emit',
        label: 'Amazon 申诉',
        params: {
          event_type: 'map.violation.amazon',
          data: { asin: '{{inputs.asin}}', listings: '{{violations.outputs.items}}' },
        },
      },
      {
        id: 'cease_letter',
        type: 'email_send',
        label: '发律师函',
        params: {
          to_email: '{{inputs.legal_email}}',
          subject: '[MAP 违规] {{inputs.asin}} 检测到 {{violations.outputs.items.length}} 起违规',
          body:
            '违规明细:\n{{violations.outputs.items}}\n\n分级: {{severity.outputs.category}}\n\n请按渠道发律师函 / 平台投诉。',
          severity: 'critical',
        },
      },
      {
        id: 'social_takedown',
        type: 'webhook_emit',
        label: 'Social Takedown',
        params: {
          event_type: 'map.violation.social',
          data: { asin: '{{inputs.asin}}', listings: '{{violations.outputs.items}}' },
        },
      },
      {
        id: 'log',
        type: 'memory_save',
        label: '存证据',
        params: {
          key: 'map:violation:{{inputs.asin}}:{{run.startedAt}}',
          value: {
            severity: '{{severity.outputs.category}}',
            violations: '{{violations.outputs.items}}',
            map_price: '{{inputs.map_price}}',
          },
        },
      },
    ],
    edges: [
      { from: 'parse_urls', to: 'scrape' },
      { from: 'scrape', to: 'extract' },
      { from: 'extract', to: 'violations' },
      { from: 'violations', to: 'severity' },
      { from: 'severity', to: 'route_channel' },
      { from: 'route_channel', to: 'amazon_violation', when: 'route_channel.outputs.case == "amazon"' },
      { from: 'route_channel', to: 'cease_letter', when: 'route_channel.outputs.case == "shopify"' },
      { from: 'route_channel', to: 'social_takedown', when: 'route_channel.outputs.case == "tiktok"' },
      { from: 'route_channel', to: 'social_takedown', when: 'route_channel.outputs.case == "social"' },
      { from: 'amazon_violation', to: 'log' },
      { from: 'cease_letter', to: 'log' },
      { from: 'social_takedown', to: 'log' },
    ],
  },
};
