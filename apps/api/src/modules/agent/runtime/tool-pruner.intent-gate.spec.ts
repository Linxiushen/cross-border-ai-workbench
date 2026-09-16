import { describe, it, expect } from 'vitest';
import { ToolPrunerService } from './tool-pruner.service';
import { MCPToolDefinition } from '../../../mcp/mcp.types';

/**
 * 锁定"电商意向门控"行为:
 *   - 电商问题(含 FBA/利润/ACOS… 任意关键词) → 25 个专业工具全量纳入。
 *   - 非电商问题(画图/闲聊) → 专业工具不再无条件背上, 但核心工具(web_search/memory…)永远在。
 *
 * 用一个**永远打 0 分**的假 embedding, 把"相关性 top-K"这条路堵死,
 * 这样最终留下的就只剩 activeAlways(核心 ⊕ 电商) + 点名工具 —— 正好暴露门控逻辑。
 */

const CORE = ['memory_save', 'memory_recall', 'scratchpad_write', 'scratchpad_read', 'spawn_subagent', 'web_search'];
const ECOM = [
  'fba_profit_calculator', 'breakeven_acos', 'inventory_reorder_point', 'pricing_strategy',
  'listing_quality_audit', 'keyword_coverage_audit', 'review_response_writer', 'ppc_campaign_diagnosis',
  'landed_cost_estimator', 'compliance_checklist', 'ppc_bid_calculator', 'tacos_analyzer',
  'breakeven_units', 'coupon_promo_roi', 'fba_storage_fee_estimator', 'profit_margin_waterfall',
  'dimensional_weight_calculator', 'roi_payback_calculator', 'bundle_pricing_calculator',
  'backend_search_terms_optimizer', 'restricted_words_checker', 'title_builder',
  'competitor_listing_teardown', 'customer_persona_builder', 'negative_keyword_recommender',
];
const FILLER = ['image_gen', 'video_gen', 'translate', 'code_run', 'chart_render'];

function def(name: string): MCPToolDefinition {
  return { name, description: `${name} does a thing`, input_schema: { type: 'object', properties: {} } };
}
const ALL: MCPToolDefinition[] = [...CORE, ...ECOM, ...FILLER].map(def);

// 假 embedding: embed 返回常量, cosineSimilarity 永远 0 (< SIMILARITY_FLOOR) → 相关性路径不放行任何工具
const fakeEmbedding: any = { embed: async () => [0, 0], cosineSimilarity: () => 0 };

function pruner() {
  return new ToolPrunerService(undefined, fakeEmbedding);
}

describe('ToolPrunerService — 电商意向门控', () => {
  it('电商问题 → 25 个专业工具全部纳入', async () => {
    const p = pruner();
    const out = await p.selectRelevant('帮我算一下这个产品的 FBA 利润和 ACOS', ALL);
    const names = new Set(out.map((t) => t.name));
    for (const n of ECOM) expect(names.has(n), `应包含 ${n}`).toBe(true);
    for (const n of CORE) expect(names.has(n), `核心 ${n}`).toBe(true);
  });

  it('非电商问题 → 专业工具被剪掉, 核心工具仍在', async () => {
    const p = pruner();
    const out = await p.selectRelevant('帮我画一张赛博朋克风格的猫', ALL);
    const names = new Set(out.map((t) => t.name));
    // 核心永远在
    for (const n of CORE) expect(names.has(n), `核心 ${n}`).toBe(true);
    // 专业工具不再无条件纳入(假 embedding 打 0 分, 没有意向 → 全部剪掉)
    const keptEcom = ECOM.filter((n) => names.has(n));
    expect(keptEcom, `非电商不应背上专业工具, 但留下了: ${keptEcom.join(',')}`).toHaveLength(0);
    // 确实剪枝了(结果数 < 全集)
    expect(out.length).toBeLessThan(ALL.length);
  });

  it('点名某个专业工具 → 即使非电商语境也只纳入被点名的那个', async () => {
    const p = pruner();
    // 句子里不含任何电商关键词(避免触发全量门控), 只点名 inventory_reorder_point —— 工具名本身也不含关键词。
    const out = await p.selectRelevant('用 inventory_reorder_point 看看就行', ALL);
    const names = new Set(out.map((t) => t.name));
    expect(names.has('inventory_reorder_point'), '被点名的工具应纳入').toBe(true);
    expect(names.has('fba_profit_calculator'), '没点名的专业工具不应纳入').toBe(false);
  });
});
