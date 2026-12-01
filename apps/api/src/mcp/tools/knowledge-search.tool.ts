import { Injectable, Optional } from '@nestjs/common';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { RagService } from '../../modules/rag/rag.service';
import { HydeRerankService } from '../../modules/rag/hyde-rerank.service';
import { CragService } from '../../modules/rag/crag.service';
import { RetrievalRouterService } from '../../modules/rag/retrieval-router.service';
import { MultiQueryService } from '../../modules/rag/multi-query.service';
import { abortable } from '../../common/abortable';
import { retrievalContext, validateKnowledgeTags, validateRetrievalQuery } from '../../modules/rag/retrieval-context';

@Injectable()
export class KnowledgeSearchTool implements MCPTool {
  constructor(
    private readonly rag: RagService,
    @Optional() private readonly hyde?: HydeRerankService,
    @Optional() private readonly crag?: CragService,
    @Optional() private readonly router?: RetrievalRouterService,
    @Optional() private readonly multi?: MultiQueryService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'knowledge_search',
    description:
      '在用户的知识库（已上传的产品手册 / 卖家政策 / 历史 listing / 竞品资料）里语义检索相关段落。' +
      '当用户问"我的品牌怎么定位"、"上次那条 listing 写的什么"、"政策里允许这样吗" 等问题时优先调。' +
      '返回 top-K 段落 + 来源文档名 + 相关性分数。' +
      '✓ 数据来源: 真实查询用户自己上传的文档 (Prisma + embedding cosine)。' +
      '调用结果会在 provenance.source 标记为 "real"。' +
      '⚠ 重要：引用 results[].text 给用户时必须以「(来源: {docTitle})」内联注明文档名。不带来源的引用视为编造。' +
      '若 results 为空（count=0），如实告诉用户"知识库里没有相关内容"，不要用其他来源凑答案。',
    avgDurationSec: 0.3,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 4000, description: '检索文本（自然语言问句即可）' },
        top_k: { type: 'integer', minimum: 1, maximum: 10, description: '返回数量，默认 5' },
        tags: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 64 }, description: '可选：限定在带这些 tag 的文档里查' },
        corrective: { type: 'boolean', description: '启用 CRAG：检索质量差时自动 query rewrite 重试。慢但召回质量更高，适合复杂查询。' },
        auto: { type: 'boolean', description: '自动路由：让分类器决定走 none/naive/hyde/crag 哪种策略。覆盖 corrective 选项。推荐默认 true。' },
        multi_query: { type: 'boolean', description: '启用 multi-query fan-out: 同时搜原 query + 3 个 LLM-生成的变体，RRF 融合。召回 recall +10~15%，适合知识库内容多样的场景。' },
      },
      required: ['query'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    ctx.signal?.throwIfAborted();
    validateRetrievalQuery(input.query);
    validateKnowledgeTags(input.tags);
    const execution = retrievalContext({ tenantId: ctx.tenantId, userId: ctx.userId, connectionId: ctx.modelConnectionId, modelId: ctx.modelId, signal: ctx.signal });
    const topK = input.top_k ?? 5;
    let mode: string;
    let results;
    let confidence: 'high' | 'medium' | 'low' | undefined;
    let rewrites: string[] | undefined;

    // Uploaded/deleted documents must be visible immediately. A tenant/input
    // result cache cannot represent this mutable index. Check it before models.
    const indexed = await this.rag.hasIndexedContent(ctx.tenantId, input.tags, ctx.signal);
    ctx.signal?.throwIfAborted();
    if (!indexed) {
      results = [];
      mode = 'empty_index';
    } else if (input.multi_query && this.multi) {
      // Multi-query fan-out + RRF fusion
      const out = await abortable(() => this.multi!.retrieveMultiQuery({ ...execution, query: input.query, tags: input.tags, topK }), ctx.signal);
      results = out.results;
      mode = `multi_query(${out.method},n=${out.queriesUsed.length})`;
      rewrites = out.queriesUsed.slice(1); // 除原 query 之外的 variants
    } else if (input.auto && this.router) {
      // 自适应路由 —— Haiku 分类器决定策略 + FeatureFlag gating
      const out = await abortable(() => this.router!.retrieveAdaptive({
        ...execution,
        query: input.query,
        tags: input.tags,
        topK,
      }), ctx.signal);
      results = out.results;
      mode = out.gated
        ? `auto:${out.classifiedAs}→${out.strategy}(gated)`
        : `auto:${out.strategy}`;
      confidence = out.confidence;
    } else if (input.corrective && this.crag) {
      // CRAG: query rewrite + 多次 retrieve merge
      const out = await abortable(() => this.crag!.retrieve({ ...execution, query: input.query, tags: input.tags, topK }), ctx.signal);
      results = out.results;
      mode = out.corrective ? `crag(${out.judgeVerdict})` : `hyde+rerank(${out.judgeVerdict})`;
      confidence = out.confidence;
      rewrites = out.rewrites;
    } else if (this.hyde) {
      const hydeOut = await abortable(() => this.hyde!.retrieveHydeRerank({ ...execution, query: input.query, tags: input.tags, topK }), ctx.signal);
      results = hydeOut.results;
      mode = hydeOut.rerankUsed ? 'hyde+rerank' : hydeOut.hydeUsed ? 'hyde+cosine' : 'cosine';
    } else {
      results = await abortable(() => this.rag.retrieve({ ...execution, query: input.query, tags: input.tags, topK }), ctx.signal);
      mode = 'cosine';
    }

    ctx.signal?.throwIfAborted();
    // Knowledge base retrieval is over real tenant-uploaded docs. Results are
    // verbatim text. Map the retriever's high/medium/low confidence to a
    // numeric value the LLM protocol can read.
    const confNum =
      confidence === 'high' ? 0.85 : confidence === 'medium' ? 0.6 : confidence === 'low' ? 0.35 : undefined;
    // 自适应路由可能判定"本问题无需检索"(strategy='none') → mode 形如 auto:none，此时 KB 根本没被查询。
    const retrievalSkipped = mode.includes('none');
    const provenance =
      results.length === 0
        ? retrievalSkipped
          ? {
              // 未检索 ≠ 检索后无结果：诚实标 estimated（也避免被 tool-cache 当 real 缓存），别让模型谎称"知识库无相关内容"。
              source: 'estimated' as const,
              confidence: 0,
              note: '本次未检索知识库：自适应分类器判断该问题无需知识库（KB 未被查询）。请勿据此告诉用户"知识库里没有相关内容"。',
            }
          : {
              source: 'real' as const,
              confidence: 0,
              freshness: new Date().toISOString(),
              note: 'knowledge base returned no matches — tell the user no relevant docs were found rather than inventing an answer.',
            }
        : {
            source: 'real' as const,
            freshness: new Date().toISOString(),
            ...(confNum !== undefined ? { confidence: confNum } : {}),
            note: `${results.length} chunks retrieved via ${mode}; cite each by its docTitle when surfacing content to the user.`,
          };

    return {
      output: {
        query: input.query,
        count: results.length,
        retrievalMode: mode,
        confidence,
        ...(rewrites?.length ? { queryRewrites: rewrites } : {}),
        results: results.map((r) => ({
          docTitle: r.docTitle,
          ordinal: r.ordinal,
          score: +r.score.toFixed(3),
          text: r.text,
        })),
        _citation_rule:
          'Every quoted span MUST be attributed inline as (来源: {docTitle}). Unattributed knowledge_search content is treated as fabrication.',
      },
      artifacts: [
        {
          kind: 'text' as const,
          text: results.length
            ? results
                .map((r, i) => `[${i + 1}] ${r.docTitle} (#${r.ordinal}, sim ${r.score.toFixed(2)})\n${r.text.slice(0, 200)}${r.text.length > 200 ? '...' : ''}`)
                .join('\n\n')
            : retrievalSkipped
              ? '（本次未检索知识库：分类器判断该问题无需知识库）'
              : '（知识库无相关内容）',
        },
      ],
      creditsCharged: 1,
      provenance,
    };
  }
}
