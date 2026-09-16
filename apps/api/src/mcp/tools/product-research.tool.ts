import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition, ProvenanceTag } from '../mcp.types';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { gatherGrounding, groundingPromptBlock, groundedProvenance } from './tool-grounding';

/**
 * product_research —— 跨境选品调研。
 *
 * 数据来源（两条路径，按 provider 是否配置自动切换）：
 *  - 已配置联网搜索（prod WEB_SEARCH_PROVIDER=qwen）→ 联网搜真实市场资料，再让 LLM **只从搜到的文本里提炼**
 *    真实竞品/品牌名、合理价格带、评分区间、需求/竞争的**定性**信号；asin/bsr/monthly_sales 一律留 null
 *    （没有 SP-API/Keepa，绝不编造）。provenance.source='mixed'。
 *  - 未配置（无 provider / 无命中）→ 退回历史合成占位路径（Math.random），明确标 source:'synthetic'，
 *    用 _warning 诚实提示"请勿据此判断市场"。
 *
 * 硬规则（[[data-honesty]]）：联网路径下也绝不凭空写真实 ASIN/BSR/月销量——这些只能由 SP-API/Keepa 提供，
 * 搜不到就留 null，宁缺毋假。
 */
@Injectable()
export class ProductResearchTool implements MCPTool {
  private readonly logger = new Logger(ProductResearchTool.name);
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'product_research',
    description:
      '跨境选品调研：给定品类或关键词，返回竞品/品牌、价格带、评分区间、需求与竞争的定性信号。' +
      '数据来源随部署而定：**配置了联网搜索时**（prod）会联网搜真实市场资料并由 LLM 仅从中提炼真实竞品/品牌/价格带/评分（provenance=mixed），' +
      '此时 asin/bsr/monthly_sales 留空（无 SP-API/Keepa，不编造）；**未配置联网搜索时**退回 Math.random 合成占位数据（provenance=synthetic），仅供 UX 演示。' +
      '⚠ 当返回为合成占位（synthetic）时，严禁将其中任何具体数字作为决策依据，回复用户时必须明示"这是合成示例数据，请勿据此判断市场"。' +
      '需要真实 ASIN/BSR/月销量请接入 Amazon SP-API + Brand Analytics / Keepa。',
    avgDurationSec: 6,
    preferredTier: 'sonnet',
    complexity: 'medium',
    cache: { ttlSeconds: 3600 }, // 1h 缓存 —— 选品调研同关键词短期内复用合理
    likelyFollowedBy: ['review_summary', 'keyword_mining', 'competitor_compare'],
    input_schema: {
      type: 'object',
      properties: {
        keyword_or_category: { type: 'string', description: '品类或关键词 e.g. "yoga mat", "smart home"' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP'], description: '市场' },
        max_results: { type: 'integer', minimum: 5, maximum: 50, description: '返回数量 默认 10' },
      },
      required: ['keyword_or_category', 'marketplace'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const toolUseId = (ctx as any).toolUseId as string | undefined;
    const emitProgress = (phase: string, ratio?: number, detail?: string) => {
      if (toolUseId && ctx.emit) ctx.emit({ type: 'tool_progress', toolUseId, phase, ratio, detail });
    };
    const keyword = input.keyword_or_category;
    const marketplace = input.marketplace;
    // Clamp with BOTH a floor and a ceiling, coercing to a safe integer.
    // The MCP dispatcher does not enforce the input_schema's minimum/integer
    // constraints, so max_results is fully caller-controlled: a negative value
    // would throw `RangeError: Invalid array length` at Array.from({ length: n }),
    // and 0 / non-numeric would yield empty candidates → Math.max([])=-Infinity etc.
    const n = Math.max(1, Math.min(Math.floor(Number(input.max_results) || 10), 50));

    // ── 1) Grounding：联网搜真实市场资料（provider 配了才有；否则 source='none'）──
    emitProgress('querying_marketplaces', 0.2, `${marketplace}: scanning ${keyword}`);
    const g = await gatherGrounding(this.moduleRef, {
      query: `best ${keyword} on amazon ${marketplace} 2026 top products brands price range ratings reviews`,
      market: marketplace,
      count: Math.min(input.max_results ?? 8, 8),
    });

    // ── 2) 联网命中 → 让 LLM 仅从搜到的文本提炼真实信号（asin/bsr/monthly_sales 一律 null）──
    if (g.source !== 'none') {
      const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
      if (structured) {
        emitProgress('extracting_real_signals', 0.7, 'LLM 从联网资料提炼竞品/品牌/价格带/评分');
        const r = await structured.complete<ExtractedResearch>({
          system: SYSTEM_PROMPT,
          user: buildUserPrompt(keyword, marketplace, n, g),
          schema: OUTPUT_SCHEMA,
          model: 'sonnet',
          maxRetries: 1,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          reasonTag: 'product_research',
        });

        if (r.ok) {
          const data = r.data;
          const candidates = (Array.isArray(data.candidates) ? data.candidates : [])
            .slice(0, n)
            .map((c) => ({
              // 真实信号（从联网文本提炼）：
              brand_or_product: String(c.brand_or_product ?? '').trim(),
              price_usd: typeof c.price_usd === 'number' && isFinite(c.price_usd) ? +c.price_usd.toFixed(2) : null,
              rating: typeof c.rating === 'number' && isFinite(c.rating) ? +c.rating.toFixed(1) : null,
              notes: c.notes ? String(c.notes) : undefined,
              // 没有 SP-API/Keepa —— 这些只能来自真实接口，绝不编造：
              asin: null,
              bsr: null,
              review_count: null,
              monthly_sales_est: null,
              opportunity_score: null,
            }))
            .filter((c) => c.brand_or_product);

          const priceRange = Array.isArray(data.price_range_usd) && data.price_range_usd.length === 2
            ? [Number(data.price_range_usd[0]), Number(data.price_range_usd[1])].map((x) => (isFinite(x) ? +x.toFixed(2) : null))
            : null;
          const ratingRange = Array.isArray(data.rating_range) && data.rating_range.length === 2
            ? [Number(data.rating_range[0]), Number(data.rating_range[1])].map((x) => (isFinite(x) ? +x.toFixed(1) : null))
            : null;

          const baseProv: ProvenanceTag = {
            source: 'estimated',
            confidence: 0.6,
            note:
              'product_research：竞品/品牌/价格带/评分由 LLM 仅从联网搜到的真实资料中提炼；' +
              'ASIN/BSR/月销量留空（无 SP-API/Keepa，不编造）。',
          };
          const provenance = groundedProvenance(baseProv, g);

          return {
            output: {
              keyword,
              marketplace,
              candidate_count: candidates.length,
              price_range_usd: priceRange,
              rating_range: ratingRange,
              demand_signal: data.demand_signal ?? null,
              competition_narrative: data.competition_narrative ?? null,
              opportunity_narrative: data.opportunity_narrative ?? null,
              candidates,
              _note:
                '联网 grounding（mixed）：竞品/品牌/价格带/评分提炼自' +
                (g.source === 'web_search' ? `联网搜索(${g.provider ?? 'web'})` : '调用方提供') +
                '的真实资料。' +
                'ASIN / BSR / review_count / monthly_sales_est 为 null —— 这些需 Amazon SP-API + Brand Analytics / Keepa，未接入故不提供，请勿据此填充具体数字。',
            },
            artifacts: [
              {
                kind: 'product_candidates' as any,
                data: {
                  keyword,
                  marketplace,
                  stats: { count: candidates.length, priceRange, ratingRange, demandSignal: data.demand_signal ?? null },
                  candidates,
                  provenance: 'grounded',
                },
              } as any,
            ],
            creditsCharged: 80,
            provenance,
          };
        }
        this.logger.warn(`product_research LLM extraction failed: ${r.error}`);
      } else {
        this.logger.warn('product_research grounded but StructuredOutputService unavailable; falling back to synthetic.');
      }
    }

    // ── 3) 未联网（无 provider / 无命中 / LLM 不可用）→ 保留历史合成占位路径（诚实标 synthetic）──
    emitProgress('scoring_opportunities', 0.7, 'BSR / review / margin → opportunity_score (synthetic)');
    const SUFFIXES = ['Pro', 'Lite', 'Mini', 'Max', 'Air', 'Plus', 'Studio', 'Active', 'Sport', 'Classic'];
    const candidates = Array.from({ length: n }).map((_, i) => ({
      asin: `B0${(Math.random() * 1e8).toString(36).toUpperCase().slice(0, 8).padEnd(8, '0')}`,
      title: `${keyword} ${SUFFIXES[i % SUFFIXES.length]} #${i + 1}`,
      bsr: Math.floor(1000 + Math.random() * 50_000),
      review_count: Math.floor(20 + Math.random() * 4000),
      rating: +(3.2 + Math.random() * 1.6).toFixed(1),
      price_usd: +(9 + Math.random() * 80).toFixed(2),
      monthly_sales_est: Math.floor(500 + Math.random() * 12_000),
      opportunity_score: +(0.4 + Math.random() * 0.55).toFixed(2),
    })).sort((a, b) => b.opportunity_score - a.opportunity_score);

    // Defensive: never compute Math.max([])/Math.min([])/division-by-zero on an
    // empty candidate set (n is clamped to >=1 above, but keep stats honest as null
    // rather than emitting -Infinity/+Infinity/NaN should candidates ever be empty).
    const topPrice = candidates.length ? Math.max(...candidates.map((c) => c.price_usd)) : null;
    const minPrice = candidates.length ? Math.min(...candidates.map((c) => c.price_usd)) : null;
    const avgRating = candidates.length
      ? +(candidates.reduce((s, c) => s + c.rating, 0) / candidates.length).toFixed(1)
      : null;
    const totalSales = candidates.reduce((s, c) => s + c.monthly_sales_est, 0);

    return {
      output: {
        keyword,
        marketplace,
        candidate_count: candidates.length,
        price_range_usd: [minPrice, topPrice],
        avg_rating: avgRating,
        est_total_monthly_sales: totalSales,
        top_3_asins: candidates.slice(0, 3).map((c) => c.asin),
        candidates,
        _warning:
          'SYNTHETIC PLACEHOLDER DATA — ASIN / BSR / price / rating / monthly_sales are Math.random-generated. ' +
          'Do NOT cite these numbers as real market intelligence. Bind a real Amazon SP-API account or Keepa key (and configure WEB_SEARCH_PROVIDER for grounded research) to get live numbers.',
      },
      artifacts: [
        {
          kind: 'product_candidates' as any,
          data: {
            keyword,
            marketplace,
            stats: { count: candidates.length, priceRange: [minPrice, topPrice], avgRating, totalSales },
            candidates,
            provenance: 'synthetic',
          },
        } as any,
      ],
      creditsCharged: 80,
      provenance: {
        source: 'synthetic',
        confidence: 0,
        note:
          'product_research returned Math.random-generated ASINs/BSR/price/rating (no web-search provider configured, ' +
          'no live Amazon catalog or Keepa integration). The numbers look plausible but reflect no real market.',
      },
    };
  }
}

// ─────────────────────────────────────────────────────────────
interface ExtractedCandidate {
  brand_or_product: string;
  price_usd?: number | null;
  rating?: number | null;
  notes?: string | null;
}
interface ExtractedResearch {
  candidates: ExtractedCandidate[];
  price_range_usd?: [number, number] | number[];
  rating_range?: [number, number] | number[];
  demand_signal?: string;
  competition_narrative?: string;
  opportunity_narrative?: string;
}

const OUTPUT_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      description: '从联网资料中**实际出现**的真实竞品 / 品牌；只列资料里提到的，不要补足数量、不要编造。',
      items: {
        type: 'object',
        properties: {
          brand_or_product: { type: 'string', description: '资料中出现的真实品牌名或产品名' },
          price_usd: { type: 'number', description: '资料中明确提到的该产品价格(USD)，没提到则省略——不要估' },
          rating: { type: 'number', description: '资料中明确提到的星级(1-5)，没提到则省略——不要估' },
          notes: { type: 'string', description: '一句话定性说明（卖点/定位/差评点等，来自资料）' },
        },
        required: ['brand_or_product'],
      },
    },
    price_range_usd: { type: 'array', items: { type: 'number' }, description: '该品类的真实价格带 [低, 高]（USD），来自资料；资料没有价格则省略' },
    rating_range: { type: 'array', items: { type: 'number' }, description: '观察到的评分区间 [低, 高]（1-5）；资料没有则省略' },
    demand_signal: { type: 'string', description: '需求强弱的**定性**判断与依据（如"热门/上升/小众"），不要给精确月搜索量或销量数字' },
    competition_narrative: { type: 'string', description: '竞争格局简述（头部品牌集中度、价格战、差异化空间等）' },
    opportunity_narrative: { type: 'string', description: '机会点与切入角度的简要叙述（基于资料的定性判断）' },
  },
  required: ['candidates'],
};

const SYSTEM_PROMPT =
  '你是资深的 Amazon 跨境选品分析师。你**只能**依据用户给到的"联网搜到的真实资料"来作答。\n' +
  '硬规则（数据诚实，违者无效）：\n' +
  '• 只提炼资料里**真实出现**的品牌/产品/价格/评分；资料没提到的字段一律省略，绝不估、绝不编。\n' +
  '• candidates 只列资料中实际出现的竞品，宁少勿多，**不要**为凑数量而编造产品。\n' +
  '• 绝不输出 ASIN、BSR、精确月搜索量、精确月销量这类需要 SP-API/Keepa 才能得到的数字——平台会另行处理，你给了也会被丢弃。\n' +
  '• 需求/竞争/机会用**定性**描述（强弱、趋势、格局、空间），不要伪造精确数字。\n' +
  '只通过 respond_with_structured_output 工具返回 JSON。';

function buildUserPrompt(keyword: string, marketplace: string, n: number, g: { text: string; source: string; provider?: string }): string {
  const lines = [
    `品类/关键词：${keyword}`,
    `目标市场：${marketplace}`,
    `期望最多列出 ${n} 个真实竞品（资料里有几个就列几个，不要凑数）。`,
    groundingPromptBlock(g as any, `${keyword}（${marketplace} 市场）选品竞品/价格带/评分`),
    '\n请按 schema 输出：candidates（仅资料中真实出现的竞品/品牌）、price_range_usd、rating_range、demand_signal（定性）、competition_narrative、opportunity_narrative。',
  ];
  return lines.filter(Boolean).join('\n');
}
