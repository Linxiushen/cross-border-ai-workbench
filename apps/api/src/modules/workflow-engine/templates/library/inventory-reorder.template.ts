/**
 * Inventory Reorder — automated PO trigger when projected days-of-cover dips below threshold.
 *
 * 流程: amazon_sync_inventory → llm_extract(在售SKU+在仓数) → map_expr(算 days_of_cover)
 *      → filter(< threshold) → parallel_map(为每个 SKU 算 PO 数量) → llm_generate(PO 说明)
 *      → email_send(发供应商) → webhook_emit(ERP 同步)
 *
 * 覆盖节点: amazon_sync_inventory, llm_extract, map_expr, filter, parallel_map,
 *         llm_generate, email_send, webhook_emit, assert
 */

import type { TemplateBlueprint } from '../template-types';

export const INVENTORY_REORDER_TEMPLATE: TemplateBlueprint = {
  key: 'inventory-reorder',
  name: '补货 PO 自动生成',
  category: 'inventory',
  shortDescription: '同步库存 → 算可售天数 → 缺货 SKU 自动算 PO → 一键发供应商。',
  longDescription:
    '每日定时跑: 同步 FBA + 自仓库存,llm_extract 抽出每 SKU 的 7 天销量与在仓数量,map_expr 算 projected_days_of_cover,filter 出低于阈值的 SKU,parallel_map 给每个 SKU 用历史 lead_time + safety_stock 算最优 PO 数量,llm_generate 写一份正式 PO 说明发给对应供应商邮箱,同时 webhook_emit 让 ERP 接管下单。',
  estimatedDurationSec: 240,
  difficulty: 'intermediate',
  tags: ['inventory', 'reorder', 'cron', 'supplier'],
  icon: 'package',
  highlights: [
    'map_expr 现场算 days_of_cover, 比 SQL 更灵活',
    'parallel_map 每个 SKU 单独算 PO 数量, 并行 10 路',
    '自动生成 PO 邮件正文 + webhook 通知 ERP',
  ],
  inputsForm: [
    { key: 'days_of_cover_threshold', label: '可售天数阈值', type: 'number', default: 14 },
    { key: 'lead_time_days', label: '默认 Lead Time (天)', type: 'number', default: 30 },
    { key: 'safety_stock_days', label: '安全库存 (天)', type: 'number', default: 7 },
    { key: 'supplier_email', label: '供应商邮箱', type: 'string', required: true },
  ],
  definition: {
    inputs: {
      days_of_cover_threshold: { type: 'number', default: 14 },
      lead_time_days: { type: 'number', default: 30 },
      safety_stock_days: { type: 'number', default: 7 },
      supplier_email: { type: 'string', required: true },
    },
    nodes: [
      {
        id: 'sync',
        type: 'amazon_sync_inventory',
        label: '同步库存',
        params: {},
        retries: 2,
        timeoutSec: 120,
      },
      {
        id: 'extract',
        type: 'llm_extract',
        label: '抽 SKU+销量',
        params: {
          text: '{{sync.outputs.raw}}',
          fields: [
            { name: 'skus', type: 'array', description: '[{sku, on_hand, sold_7d, unit_cost}]' },
          ],
        },
        timeoutSec: 45,
      },
      {
        id: 'enrich',
        type: 'map_expr',
        label: '算可售天数',
        params: {
          array: '{{extract.outputs.data.skus}}',
          expr:
            '{ sku: item.sku, on_hand: item.on_hand, daily_velocity: item.sold_7d / 7, days_of_cover: item.on_hand / max(item.sold_7d / 7, 0.1), unit_cost: item.unit_cost }',
        },
      },
      {
        id: 'low_stock',
        type: 'filter',
        label: '筛缺货 SKU',
        params: { array: '{{enrich.outputs.items}}', predicate: 'item.days_of_cover < inputs.days_of_cover_threshold' },
      },
      {
        id: 'has_low',
        type: 'assert',
        label: '是否有缺货',
        params: { condition: 'low_stock.outputs.items.length > 0', message: '没有 SKU 低于阈值,跳过补货。' },
        continueOnError: true,
      },
      {
        id: 'compute_po',
        type: 'parallel_map',
        label: '为每 SKU 算 PO',
        params: {
          array: '{{low_stock.outputs.items}}',
          concurrency: 10,
          child: {
            type: 'set_vars',
            params: {
              vars: {
                sku: 'item.sku',
                po_qty:
                  'ceil(item.daily_velocity * (inputs.lead_time_days + inputs.safety_stock_days) - item.on_hand)',
                po_cost: 'item.unit_cost * ceil(item.daily_velocity * (inputs.lead_time_days + inputs.safety_stock_days) - item.on_hand)',
                priority: 'item.days_of_cover < 7 ? "critical" : "normal"',
              },
            },
          },
        },
      },
      {
        id: 'draft',
        type: 'llm_generate',
        label: '草拟 PO 邮件',
        params: {
          model: 'haiku',
          system: '你是采购助理,用中英双语写正式 PO 邮件,清晰列 SKU/数量/单价/合计。',
          prompt:
            '低库存 SKU + 算好的 PO:\n{{compute_po.outputs.items}}\n\n请输出邮件正文(开场 1 句、表格、合计、需求交付日期、附注)。',
        },
        timeoutSec: 60,
      },
      {
        id: 'send_po',
        type: 'email_send',
        label: '发供应商',
        params: {
          to_email: '{{inputs.supplier_email}}',
          subject: '[补货 PO] {{run.startedAt}} 紧急补单 {{low_stock.outputs.items.length}} 个 SKU',
          body: '{{draft.outputs.text}}',
          severity: 'warning',
        },
      },
      {
        id: 'sync_erp',
        type: 'webhook_emit',
        label: '同步 ERP',
        params: {
          event_type: 'inventory.reorder.created',
          data: { items: '{{compute_po.outputs.items}}', supplier: '{{inputs.supplier_email}}' },
        },
      },
    ],
    edges: [
      { from: 'sync', to: 'extract' },
      { from: 'extract', to: 'enrich' },
      { from: 'enrich', to: 'low_stock' },
      { from: 'low_stock', to: 'has_low' },
      { from: 'has_low', to: 'compute_po' },
      { from: 'compute_po', to: 'draft' },
      { from: 'draft', to: 'send_po' },
      { from: 'send_po', to: 'sync_erp' },
    ],
  },
};
