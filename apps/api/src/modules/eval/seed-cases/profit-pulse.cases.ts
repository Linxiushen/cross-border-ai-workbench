import type { EvalCase } from '../eval.types';

/**
 * Profit Pulse · 6 cases
 *
 * 评估利润 / 财务分析场景。
 */
export const PROFIT_PULSE_CASES: EvalCase[] = [
  {
    id: 'pp_sku_pnl',
    prompt: '算出 SKU-001 上个月的真实利润，扣除 FBA + 广告 + 退货',
    expectedTools: ['profit_analysis', 'ads_report'],
    mustContain: ['利润', 'FBA'],
    rubric: '应展示分项扣费明细',
  },
  {
    id: 'pp_loss_skus',
    prompt: '哪些 SKU 当前在亏钱？',
    expectedTools: ['profit_analysis'],
    mustContain: ['亏'],
    rubric: '应排序 + 标注亏损原因（高 ACOS / 高退货 / 滞销）',
  },
  {
    id: 'pp_repricing',
    prompt: '基于成本和竞品价格，给 SKU-002 推荐新售价',
    expectedTools: ['profit_analysis', 'competitor_analysis'],
    mustContain: ['售价', '成本'],
    rubric: '应说明价格弹性假设',
  },
  {
    id: 'pp_fba_fee_check',
    prompt: '我的 FBA 费用是否在合理范围？产品重 0.5kg，尺寸 20*15*5cm',
    expectedTools: ['profit_analysis'],
    mustContain: ['FBA', '费用'],
    rubric: '应给出对应尺码段 + 费率',
  },
  {
    id: 'pp_cashflow_30d',
    prompt: '预测未来 30 天现金流',
    expectedTools: ['profit_analysis'],
    mustContain: ['现金流'],
    rubric: '应包含应收 / 应付 / 库存占用',
  },
  {
    id: 'pp_refund_root_cause',
    prompt: '为什么我这周退货率突然涨了？',
    expectedTools: ['profit_analysis', 'review_analysis'],
    mustContain: ['退货', '原因'],
    rubric: '应给出至少 2 个可能原因并打分',
  },
];
