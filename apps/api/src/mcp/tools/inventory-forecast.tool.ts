import { Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { SelfConsistencyService } from '../../modules/structured/self-consistency.service';
import { gatherGrounding, groundingPromptBlock } from './tool-grounding';

@Injectable()
export class InventoryForecastTool implements MCPTool {
  constructor(
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly consistency?: SelfConsistencyService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'inventory_forecast',
    description:
      '库存预测与备货建议。输入 SKU、当前库存、最近 30 天销量，输出补货建议日期、推荐订货量、断货风险评估。' +
      '✓ 数据来源: 核心数字（days_of_stock / reorder_point 等）完全基于用户输入做确定性数学运算（daysOfStock = current_stock / dailySales 等），无 Math.random。' +
      '默认路径下 provenance.source 标记为 "estimated"（确定性数学 + 启发式风险评级）；若启用了 consensus 选项，risk_level 部分由 LLM 投票，并会先联网搜索该 SKU 的需求季节性 / 供应链与物流时效风险作 grounding，' +
      '当 consensus 真的跑了且联网拿到资料时，provenance 升级为 "mixed"（真实数学 + 联网佐证的风险判断）；联不上网时仍维持 "estimated"（仅启发式 / 纯模型推断）。' +
      '⚠ 注意：days_of_stock / reorder_point 等核心数字始终是真实数学，不会被联网内容改写；结果质量取决于用户给的 current_stock / sales_30d 是否准确，工具本身不会去验证这些输入。' +
      '默认（无 consensus）路径仅做本地数学，几乎瞬时；启用 consensus 时会联网 grounding + 3 路 LLM 投票，明显更慢（约 10 秒级）。',
    avgDurationSec: 10,
    preferredTier: 'opus',
    complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        sku: { type: 'string' },
        current_stock: { type: 'integer', description: '当前可售库存（含在途）' },
        sales_30d: { type: 'integer', description: '近 30 天销量' },
        lead_time_days: { type: 'integer', description: '生产 + 物流总时间，默认 35 天' },
        safety_stock_days: { type: 'integer', description: '安全库存（天），默认 21 天' },
        sales_trend: { type: 'string', enum: ['rising', 'flat', 'declining'], description: '近 14 天 vs 前 14 天的销售趋势（影响风险评级）' },
        consensus: { type: 'boolean', description: '启用 self-consistency: 用 3 个 LLM 投票决定 risk_level，提高判断质量。慢但更可靠。' },
      },
      required: ['sku', 'current_stock', 'sales_30d'],
    },
  };

  async execute(input: any, _ctx: MCPToolContext): Promise<MCPToolResult> {
    const dailySales = input.sales_30d / 30;
    const leadTime = input.lead_time_days ?? 35;
    const safetyDays = input.safety_stock_days ?? 21;

    const daysOfStock = dailySales > 0 ? Math.floor(input.current_stock / dailySales) : 999;
    const reorderPoint = Math.ceil(dailySales * (leadTime + safetyDays));
    const reorderQty = Math.ceil(dailySales * (leadTime + safetyDays + 30)); // 备 1 个月余量
    const stockOutDate = new Date(Date.now() + daysOfStock * 86_400_000);
    const orderByDate = new Date(stockOutDate.getTime() - leadTime * 86_400_000);

    // 启发式 risk —— 不带 trend / 用户经验的纯阈值判断
    const heuristicRisk =
      daysOfStock < leadTime ? 'critical'
      : daysOfStock < leadTime + safetyDays ? 'high'
      : daysOfStock < leadTime + safetyDays + 30 ? 'medium'
      : 'low';

    // self-consistency 投票（如果用户要求）—— 用 3 个温度跑同一题，多数投票
    let risk = heuristicRisk;
    let consensusVotes: number | undefined;
    let consensusUnanimous = false;
    let grounded = false;
    let marketContext: string | undefined;
    if (input.consensus && this.consistency) {
      const trend = input.sales_trend ?? 'flat';
      // 联网取该 SKU 的需求季节性 + 供应链/物流时效风险，作为投票的真实依据（仅在 consensus 时联网；
      // count<=4 保持紧凑，避免 3 张选票被长资料撑爆 context）。联不上网时 source==='none'，prompt 会强约束不许编。
      const g = await gatherGrounding(this.moduleRef, {
        query: `${input.sku} demand seasonality and supply-chain / shipping lead-time risk Amazon FBA`,
        market: 'US',
        count: 4,
      });
      grounded = g.source !== 'none';
      if (grounded) marketContext = g.text;
      const cs = await this.consistency.complete({
        system:
          'You are an inventory risk assessor for a cross-border ecommerce seller. Given stock data, judge the supply risk level. ' +
          'Options: critical (lose sales soon), high (urgent reorder), medium (plan reorder), low (comfortable). ' +
          'Heuristic alone is often wrong — consider sales trend, seasonality, lead-time uncertainty.',
        user:
          `SKU: ${input.sku}\n` +
          `Current stock: ${input.current_stock}\n` +
          `Daily sales avg: ${dailySales.toFixed(1)}\n` +
          `Days of stock: ${daysOfStock}\n` +
          `Lead time: ${leadTime}d\n` +
          `Safety stock target: ${safetyDays}d\n` +
          `Sales trend (last 14d vs prior 14d): ${trend}\n` +
          `Pure heuristic says: ${heuristicRisk}\n` +
          groundingPromptBlock(g, '季节性与供应链风险') +
          `\n（季节性 / 供应冲击的判断只能依据上面这段资料，资料里没有的就别臆造。）\n\n` +
          `Take into account the trend and lead time uncertainty. What's the actual risk level?`,
        answerTag: 'risk',
        n: 3,
        temperatures: [0.2, 0.5, 0.7],
        caseInsensitive: true,
        model: 'haiku',
        reasonTag: 'inventory_consensus',
      });
      if ('answer' in cs && ['critical', 'high', 'medium', 'low'].includes(cs.answer.toLowerCase())) {
        risk = cs.answer.toLowerCase();
        consensusVotes = cs.ballots.length;
        consensusUnanimous = cs.unanimous;
      }
    }

    const advice: string[] = [];
    if (risk === 'critical') advice.push(`⚠️ 立刻下单 — 当前库存约撑 ${daysOfStock} 天（生产周期 ${leadTime} 天）`);
    if (risk === 'high') advice.push(`高风险：${orderByDate.toISOString().slice(0, 10)} 前必须下单`);
    if (risk === 'medium') advice.push(`观察期：${orderByDate.toISOString().slice(0, 10)} 前下单`);
    if (risk === 'low') advice.push(`库存充足，下一次评估 ${new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)}`);
    advice.push(`推荐订货量 ${reorderQty} 件（含 ${safetyDays} 天安全库存 + 30 天周转）`);

    return {
      output: {
        sku: input.sku,
        daily_sales_avg: +dailySales.toFixed(2),
        days_of_stock: daysOfStock,
        reorder_point: reorderPoint,
        reorder_quantity: reorderQty,
        expected_stock_out_date: stockOutDate.toISOString().slice(0, 10),
        order_by_date: orderByDate.toISOString().slice(0, 10),
        risk_level: risk,
        heuristic_risk: heuristicRisk,
        ...(consensusVotes
          ? {
              risk_decided_by: 'self_consistency',
              consensus_votes: consensusVotes,
              consensus_unanimous: consensusUnanimous,
            }
          : { risk_decided_by: 'heuristic' }),
        ...(marketContext ? { market_context: marketContext } : {}),
        advice,
        _note:
          'Math runs over user-supplied current_stock + sales_30d (REAL inputs, untouched). Risk level is either a fixed-threshold heuristic or an LLM self-consistency vote. ' +
          (grounded
            ? 'For this vote the LLM was grounded on live web research of demand seasonality + supply-chain/shipping lead-time risk for the SKU (see market_context); seasonality/supply-shock claims come from that real context, not invented.'
            : 'The numeric core still assumes constant demand and does NOT model seasonality, promotions, or supply-side shocks (no live web grounding was available for this run).'),
      },
      artifacts: [
        { kind: 'text' as const, text: advice.join('\n') },
      ],
      creditsCharged: 15,
      provenance: {
        // 数字核心永远是真实数学；只有当 consensus 真的跑了 + 联网拿到资料时，整体才升级到 'mixed'（真实数学 + 联网佐证的风险投票）。
        // 否则维持 'estimated'（启发式 / 未联网的纯模型推断），不臆造数据、不假装有联网证据。
        source: grounded && consensusVotes ? 'mixed' : 'estimated',
        confidence: consensusUnanimous ? 0.8 : consensusVotes ? 0.6 : 0.55,
        note:
          'inventory_forecast: days_of_stock / reorder_point / reorder_quantity are deterministic math over user-supplied current_stock + sales_30d (REAL inputs — this numeric core is always "real" and is never altered by web content). ' +
          (grounded && consensusVotes
            ? 'risk_level here is an LLM self-consistency vote grounded on live web research (demand seasonality + supply-chain/shipping lead-time risk) — a judgment, not a certainty, but backed by real market signals.'
            : 'risk_level is a fixed-threshold heuristic OR ungrounded LLM self-consistency vote — both are judgments, not certainties. Does not factor seasonality, promo lift, or supply-chain shock (no live web grounding available).'),
      },
    };
  }
}
