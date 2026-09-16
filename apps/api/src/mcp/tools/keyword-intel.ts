import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { KeywordIntelService } from '../../modules/keyword-intel/keyword-intel.service';

/**
 * KeywordReverseAsinTool — MCP 工具版的 Reverse-ASIN。
 *
 * 让 agent_loop / planner 可以在对话流里直接调用「逆向 ASIN 挖词」,
 * 结果会持久化到 KeywordTerm / KeywordCluster,前端 keyword-intel 页面直接可见。
 */
@Injectable()
export class KeywordReverseAsinTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'keyword_reverse_asin',
    description:
      '关键词情报 · Reverse-ASIN: 给定一组竞品 ASIN,LLM 推断它们正在获取自然流量的关键词,按意图与主题聚类。' +
      '返回 terms[] 与 clusters[] —— 适合用作"挖竞品流量词"的入口。' +
      '⚠ 数据来源: 当前未接入 Amazon Brand Analytics / Helium10 — terms 是 LLM 根据 ASIN 字符串"猜"出来的关键词；searchVolume / cpcCents / competition 没有任何真实数据源，工具一律留空 (null)，不会给出估算数字。' +
      '调用结果会在 provenance.source 标记为 "estimated" (LLM-inferred)。' +
      '⚠ 关键词本身可作为投放/Listing 灵感，但工具不提供搜索量/CPC/竞争度数字，绝不可凭空编造这些数值作为投放预算依据。' +
      '回复用户时必须明示"未接入真实搜索量/CPC 数据源，相关指标为空"。',
    avgDurationSec: 15,
    preferredTier: 'sonnet',
    complexity: 'medium',
    cache: { ttlSeconds: 1800 }, // 30 min —— 同竞品短期内反查可复用
    likelyFollowedBy: ['keyword_mining', 'listing_generate', 'ad_optimize'],
    input_schema: {
      type: 'object',
      properties: {
        asins: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 20,
          description: '竞品 ASIN 列表(最多 20)',
        },
        marketplace: {
          type: 'string',
          enum: ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'],
          description: '目标市场',
        },
      },
      required: ['asins', 'marketplace'],
    },
    estimateCredits: () => 60,
  };

  constructor(@Optional() @Inject(ModuleRef) private readonly moduleRef?: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    if (!this.moduleRef) {
      return {
        output: { error: 'ModuleRef unavailable; keyword-intel module not wired' },
        creditsCharged: 0,
      };
    }
    const asins = Array.isArray(input?.asins) ? input.asins.map((a: any) => String(a)) : [];
    const marketplace = String(input?.marketplace ?? 'US');
    if (asins.length === 0) {
      return { output: { error: 'asins required' }, creditsCharged: 0 };
    }

    const svc = this.moduleRef.get(KeywordIntelService, { strict: false });
    const r = await svc.reverseAsin(ctx.tenantId, asins, marketplace);

    // Return EXACTLY the term rows this call produced (job-scoped), not a tenant-wide
    // recent-terms readback — otherwise other markets'/prior runs' keywords leak in.
    // searchVolume / cpcCents / competition are intentionally null here (no real
    // Brand Analytics / Helium10 / Keepa source is wired), so we omit them rather than
    // surfacing null as if it were a value.
    const terms = (r.terms ?? []).map((t: any) => ({
      term: t.term,
      intent: t.intent,
      clusterId: t.clusterId,
    }));

    // clusters — built from this run's clusterInfo + the persisted rows above.
    const clusters: any[] = [];
    const grouped = new Map<string, { id: string; label?: string; theme?: string; count: number; sample: string[] }>();
    for (const ci of r.clusterInfo ?? []) {
      grouped.set(ci.id, { id: ci.id, label: ci.label, theme: ci.theme, count: 0, sample: [] });
    }
    for (const t of terms) {
      if (!t.clusterId) continue;
      const g = grouped.get(t.clusterId) ?? { id: t.clusterId, count: 0, sample: [] as string[] };
      g.count += 1;
      if (g.sample.length < 5) g.sample.push(t.term);
      grouped.set(t.clusterId, g);
    }
    for (const g of grouped.values()) clusters.push(g);

    return {
      output: {
        jobId: r.jobId,
        marketplace,
        asins,
        termCount: r.persistedTerms,
        clusterCount: r.clusters,
        terms,
        clusters,
        _warning:
          'Keyword terms are LLM-inferred from the ASIN list — no Brand Analytics SQP / Helium10 / Keepa lookup is wired. ' +
          'searchVolume / cpcCents / competition are intentionally NULL (no real data source) and are omitted from each term — they are NOT estimated.',
      },
      artifacts: [
        {
          kind: 'json' as any,
          text: `Reverse-ASIN ${asins.length} ASINs → ${r.persistedTerms} terms / ${r.clusters} clusters (LLM-inferred)`,
        } as any,
      ],
      creditsCharged: 60,
      provenance: {
        source: 'estimated',
        confidence: 0.4,
        note:
          'keyword_reverse_asin uses the LLM to GUESS what keywords competitor ASINs rank for. ' +
          'No real Brand Analytics / Helium10 / Keepa data is fetched. ' +
          'Keyword strings are usable as ideation seeds; searchVolume / cpcCents / competition have no real data source and are left null (not estimated, not surfaced) until a metrics provider is wired.',
      },
    };
  }
}
