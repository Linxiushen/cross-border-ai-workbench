import { Injectable } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { OpportunityFinderService } from '../../modules/opportunity-finder/opportunity-finder.service';

/**
 * MCP tool: opportunity_scan
 *
 * Agent-facing wrapper around OpportunityFinderService. Creates a scan
 * synchronously (so the agent gets a scanId back to reason about),
 * runs it inline, and returns the top niches summary.
 *
 * Tenant scoping is enforced by the service (tenantId from ctx).
 */
@Injectable()
export class OpportunityScanTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'opportunity_scan',
    description:
      '运行一次选品机会扫描：根据种子词或品类聚合 ASIN 样本，LLM 聚类成 niches 并按 demand/competition/seasonality/barrier 四维打分。返回 scanId 和 top niches。' +
      '配置了 WEB_SEARCH_PROVIDER 时，每个 niche 的四维打分、product brief（差异化点/竞品弱点）与 reflexion 会基于实时联网搜索（真实需求/竞争/季节性/差评信号）作答，provenance.source 标记为 "mixed"。' +
      '⚠ 数据来源: 当前未接入 Amazon Catalog / SP-API，候选 ASIN 列表（asin / reviewCount / priceCents / rating / bsr / monthlyUnits）仍由 fnv1a32 + mulberry32 / Math.random 合成占位——这些逐条 ASIN 数字不是真实目录。' +
      '未联网时 provenance.source 标记为 "synthetic"，打分仅是 LLM 在占位数据上的判断。' +
      '回复用户时：mixed → 说明"四维评分与 brief 已结合实时联网市场信号，但单条 ASIN/BSR/价格仍为占位，需接入 SP-API 才是真实目录"；synthetic → 说明"本次扫描基于演示样本，niches 仅供探索灵感，不可直接据此投钱"。',
    avgDurationSec: 35,
    preferredTier: 'sonnet',
    complexity: 'high',
    likelyFollowedBy: ['product_research', 'keyword_mining', 'competitor_compare'],
    input_schema: {
      type: 'object',
      properties: {
        seedQuery: { type: 'string', description: '种子词 (与 category 二选一)' },
        category: { type: 'string', description: '品类名 (与 seedQuery 二选一)' },
        marketplace: {
          type: 'string',
          enum: ['US', 'UK', 'DE', 'JP'],
          description: '目标市场',
        },
        filters: {
          type: 'object',
          description: '可选过滤：minRevenueCents / maxReviews / minRating / priceMinCents / priceMaxCents / maxAsins',
          properties: {
            minRevenueCents: { type: 'integer' },
            maxReviews: { type: 'integer' },
            minRating: { type: 'integer' },
            priceMinCents: { type: 'integer' },
            priceMaxCents: { type: 'integer' },
            maxAsins: { type: 'integer' },
          },
        },
      },
      required: ['marketplace'],
    },
  };

  constructor(private readonly svc: OpportunityFinderService) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const toolUseId = (ctx as any).toolUseId as string | undefined;
    const emit = (phase: string, ratio?: number, detail?: string) => {
      if (toolUseId && ctx.emit) ctx.emit({ type: 'tool_progress', toolUseId, phase, ratio, detail });
    };

    if (!input.seedQuery && !input.category) {
      throw new Error('opportunity_scan: seedQuery 或 category 必填一个');
    }

    emit('creating_scan', 0.1, input.seedQuery ?? input.category);
    const scan = await this.svc.createScan(ctx.tenantId, ctx.userId, {
      seedQuery: input.seedQuery,
      category: input.category,
      marketplace: input.marketplace,
      filters: input.filters ?? {},
    });

    emit('running_scan', 0.4, `scanId=${scan.id}`);
    // createScan 已 fire-and-forget 一次 runScan。runScan 现在内部对同一 scanId 做并发合并
    // (inFlightRuns)，所以这里再 await 一次不会启动第二条并发流水线——它会 await 那条已经
    // 在跑的 background run 直到完成，保证返回时 niches 已就绪。
    try {
      await this.svc.runScan(scan.id);
    } catch (e: any) {
      // 流水线失败不阻塞返回 scanId；下面 getScan 会读到 status='failed' + 空 niches。
    }

    emit('summarizing', 0.85);
    const detail = await this.svc.getScan(ctx.tenantId, scan.id);
    const topNiches = detail.niches.slice(0, 5).map((n) => ({
      id: n.id,
      label: n.label,
      scoreOverall: n.scoreOverall,
      scoreDemand: n.scoreDemand,
      scoreCompetition: n.scoreCompetition,
      asinCount: Array.isArray(n.asinIds) ? (n.asinIds as any[]).length : 0,
      rationale: n.rationale,
    }));

    // OpportunityFinderService.runScan synthesises candidate ASINs via
    // Math.random when Amazon SP-API / Keepa credentials are absent.
    // See opportunity-finder.service.ts:generateCandidateAsins for the synth path.
    // We surface that as 'synthetic' provenance so the LLM knows the niche
    // scores reflect synthesized inputs, not the real Amazon catalog.
    const provenance = (detail as any).provenance ?? {
      source: 'synthetic' as const,
      confidence: 0,
      note:
        'opportunity_scan harvested ASIN candidates via the deterministic synthesizer (Math.random + filter, no Amazon Catalog or Keepa). ' +
        'Niche scores/labels/rationales are LLM judgments over those synthetic snapshots — useful for UX exploration only. ' +
        'Bind Amazon SP-API + Keepa for real candidates.',
    };

    return {
      output: {
        scanId: scan.id,
        status: detail.scan.status,
        marketplace: input.marketplace,
        nicheCount: detail.niches.length,
        asinCount: detail.snapshotCount,
        topNiches,
        _warning:
          provenance.source === 'real' || provenance.source === 'cached_real'
            ? undefined
            : provenance.source === 'mixed'
              ? 'Axis scores & brief are grounded in live web search, but the candidate ASIN snapshots are still SYNTHETIC. Treat search-volume/seller/trend signals as real-web-derived; treat individual ASIN/BSR/price figures as placeholders. Bind Amazon SP-API for a real catalog.'
              : 'Niche scores are computed over SYNTHETIC ASIN snapshots. The LLM rationales reflect synthesized inputs, not the live Amazon catalog. Bind Amazon SP-API for real data.',
      },
      artifacts: [
        {
          kind: 'json' as any,
          id: `opportunity_scan_${scan.id}`,
          text: JSON.stringify({ scanId: scan.id, topNiches, provenance }, null, 2),
        },
      ],
      creditsCharged: 120,
      provenance,
    };
  }
}
