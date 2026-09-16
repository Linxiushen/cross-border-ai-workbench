import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { ProfitPulseService } from '../../modules/profit-pulse/profit-pulse.service';

/**
 * sku_profit_explain MCP tool
 *
 * Agent 视角: 给 SKU + 可选 period, 返回最新利润 snapshot + open anomalies + LLM 写的诊断叙事。
 *
 * 走 ProfitPulseService.explainSku —— 复用 controller 同一条调用路径 (含 tenant 隔离),
 * 内部已经包了 StructuredOutputService 调用, 这里只是 MCP 包装。
 */
@Injectable()
export class SkuProfitExplainTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'sku_profit_explain',
    description:
      '解释单个 SKU 的真利润现状: 返回最新 SkuProfitSnapshot (单位 / 营收 / COGS / 广告 / 退款 / 净利) + 当期未关闭异常 (margin/fees/adSpend/refunds 维度) + LLM 写的 root-cause 叙事与下一步动作建议. 用于卖家问 "X SKU 利润为什么掉了?" 类问题.' +
      '⚠ 数据来源: snapshot 数字（revenue/COGS/refunds）来自 AmazonOrderItem 真实订单表 — 真实数据；但 adSpend 上游目前混入了 ads-sync 的合成 mockCampaigns 数据，污染了"广告费用"维度。' +
      '调用结果 provenance.source 会标 "mixed"，但 narrative 里若涉及 adSpend 应额外标注 "(广告花费来自演示数据)"。' +
      '⚠ LLM 写的 narrative / root-cause 是对真实 snapshot 数字的解读，应作为"AI 诊断"呈现而非"事实"；' +
      '当联网搜索可用(WEB_SEARCH_PROVIDER 已配)时，叙事会额外引用该 SKU 的真实市场背景(费用调整/竞品定价/品类趋势)作 grounding，此时 narrative 标 mixed；未联网时叙事仅基于快照数字、保持 estimated。',
    avgDurationSec: 4,
    preferredTier: 'sonnet',
    complexity: 'medium',
    // 不缓存 —— LLM 叙事 / 异常实时性敏感
    likelyFollowedBy: ['ad_optimize', 'review_summary'],
    input_schema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'Amazon SKU' },
        period: {
          type: 'string',
          enum: ['d', 'w', 'm'],
          description: '聚合周期, 默认 d (按天)',
        },
        since: {
          type: 'string',
          description: '(可选) ISO 时间, 若 SKU 暂无 snapshot 会触发 rollup',
        },
      },
      required: ['sku'],
    },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const svc = this.moduleRef.get(ProfitPulseService, { strict: false });
    const sku = String(input.sku ?? '').trim();
    if (!sku) throw new Error('sku 必填');
    const period = (input.period ?? 'd') as 'd' | 'w' | 'm';

    // Validate `since` before forwarding to runRollup — a malformed ISO string
    // becomes an Invalid Date that Prisma rejects with a thrown error
    // (surfacing as a tool_error/500). Drop it (pass undefined) if invalid.
    let since: string | undefined;
    if (input.since != null && String(input.since).trim() !== '') {
      const d = new Date(String(input.since));
      since = Number.isNaN(d.getTime()) ? undefined : String(input.since);
    }

    let result = await svc.explainSku(ctx.tenantId, sku, period);
    // 若没 snapshot, 触发一次 rollup 再尝试
    if (!result.snapshot) {
      await svc.runRollup(ctx.tenantId, period, since);
      result = await svc.explainSku(ctx.tenantId, sku, period);
    }

    // ProfitPulseService.explainSku threads up a `grounded` flag: true when the
    // anomaly narrative actually pulled REAL market background via web search.
    const grounded = (result as any).grounded === true;

    // Did the rollup actually produce a snapshot for this SKU/period? When it
    // did NOT (no Amazon account / no orders), there is NO real data — the
    // narrative is just the honest "请先调 runRollup" placeholder. We must NOT
    // label that as real-backed 'mixed' with breakdown.snapshot:'real'.
    const hasSnapshot = result.snapshot != null;

    // ProfitPulseService.explainSku may attach its own provenance on the
    // result. If absent, default based on whether a real snapshot exists:
    //  - snapshot present → 'mixed': snapshot/anomalies are real-DB math, but
    //    adSpend may be polluted by mock Ads campaigns and narrative is LLM prose.
    //  - snapshot absent  → honest under-claim: no real data was found.
    const svcProv = (result as any).provenance as
      | { source: 'real' | 'cached_real' | 'seeded_demo' | 'synthetic' | 'mixed'; note?: string }
      | undefined;
    const provenance =
      svcProv ??
      (hasSnapshot
        ? {
            source: 'mixed' as const,
            confidence: grounded ? 0.75 : 0.7,
            freshness: new Date().toISOString(),
            note:
              'Snapshot revenue / COGS / refunds come from real AmazonOrderItem rows when SP-API is bound; ' +
              'adSpend may be from the mock Ads campaign seeder when the Ads API is NOT connected — verify in /settings → Amazon. ' +
              (grounded
                ? 'Narrative is LLM judgment over snapshot deltas, corroborated by REAL market background fetched via web search (web_search grounding).'
                : 'Narrative is LLM judgment over snapshot deltas.'),
            breakdown: {
              snapshot: 'real' as const,
              anomalies: 'real' as const,
              // When the narrative was grounded on live web data it's 'mixed' (real
              // market signals + AI prose); otherwise it stays the honest 'estimated'.
              narrative: (grounded ? 'mixed' : 'estimated') as 'mixed' | 'estimated',
            },
          }
        : {
            // No SkuProfitSnapshot for this SKU/period — nothing real to report.
            // Honest under-claim so the LLM tells the user to bind their account.
            source: 'synthetic' as const,
            confidence: 0,
            freshness: new Date().toISOString(),
            note:
              'No SkuProfitSnapshot for this SKU/period — bind your Amazon account (SP-API) or run a rollup so there is real order data to analyze. No real profit figures were produced.',
          });

    return {
      output: {
        sku,
        period,
        snapshot: result.snapshot,
        anomalies: result.anomalies,
        narrative: result.narrative,
        grounded,
        _note: !hasSnapshot
          ? 'No SkuProfitSnapshot exists for this SKU/period — there is NO real profit data to interpret. Tell the user to bind their Amazon account (SP-API) or run a rollup first; do not present the narrative as analysis of real numbers.'
          : 'snapshot/anomalies math is over real AmazonOrderItem rows when SP-API is bound. ' +
            (grounded
              ? 'narrative is LLM judgment corroborated by REAL market background (web_search grounding) — still quote it as an AI interpretation, and treat any number as authoritative only if it also appears in the snapshot.'
              : 'narrative is LLM judgment over the snapshot numbers only (no live market grounding this run) — quote it as an interpretation, not a fact.'),
      },
      artifacts: [
        {
          kind: 'text',
          text: result.narrative,
        },
      ],
      creditsCharged: 25,
      provenance,
    };
  }
}
