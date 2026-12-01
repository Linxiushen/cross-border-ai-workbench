import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { RagService, RetrieveResult } from './rag.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { ModelRouterService } from '../router/model-router.service';
import { abortable } from '../../common/abortable';
import { retrievalContext, RetrievalExecutionContext } from './retrieval-context';

const FANOUT_N = 4;             // 总搜索 query 数 = 原始 + 3 个变体（默认）
const DEFAULT_TOPK = 5;
const RRF_K = 60;               // Reciprocal Rank Fusion 常数（论文推荐 60）

const ExpansionSchema = z.object({
  queries: z.array(z.string()).max(5),
});

const EXPANSION_PROMPT = `Generate ${FANOUT_N - 1} alternative phrasings of the user's question for parallel retrieval.

Each variant should:
- Express the same intent in different vocabulary (synonyms, different angles, more/less specific)
- Stay short (≤ 12 words)
- Cover different lexical surfaces (one might match keyword, another match concept)

Output ONLY a JSON object:
{"queries": ["variant 1", "variant 2", "variant 3"]}`;

/**
 * Multi-Query Retrieval (Microsoft 2023 / LangChain MultiQueryRetriever)
 *
 * 与 HyDE / CRAG 区别:
 *   - HyDE: 用 1 个假想答案 embed
 *   - CRAG: 检索差才 rewrite + retry（reactive）
 *   - Multi-Query: 无条件 fan-out N 个 phrasing 并行搜索 + RRF 融合（proactive）
 *
 * 算法 (Reciprocal Rank Fusion):
 *   1. 让 Haiku 一次性写 N-1 个变体 query
 *   2. 原 query + N-1 个变体并行 retrieve 各自 top-K
 *   3. 每个 chunk 在每个 query 里的 rank 算 1/(k+rank)；累加跨 query
 *   4. RRF 总分降序取 top-K
 *
 * 召回 recall @5 通常比单 query +10~15%，比 HyDE+rerank 略好；成本: 一次 query expansion + N 次 cosine
 * 适合: 知识库内容多样，单一 phrasing 可能漏掉
 */
@Injectable()
export class MultiQueryService {
  private readonly logger = new Logger(MultiQueryService.name);
  private stats = { calls: 0, expansionFailed: 0, totalSubQueries: 0 };

  constructor(
    private readonly rag: RagService,
    @Optional() private readonly structured?: StructuredOutputService,
    @Optional() private readonly router?: ModelRouterService,
  ) {}

  async retrieveMultiQuery(input: RetrievalExecutionContext & {
    query: string;
    tags?: string[];
    topK?: number;
  }): Promise<{ results: RetrieveResult[]; queriesUsed: string[]; method: 'rrf' | 'fallback' }> {
    input.signal?.throwIfAborted();
    if (input.connectionId && !this.structured) throw new BadRequestException('所选模型的结构化检索服务不可用');
    this.stats.calls++;
    const topK = input.topK ?? DEFAULT_TOPK;
    const execution = retrievalContext(input);

    // Step 1: 生成变体
    let variants: string[] = [];
    if (this.structured) {
      const r = await abortable(() => this.structured!.completeZod({
        ...execution,
        system: EXPANSION_PROMPT,
        user: input.query,
        model: 'haiku',
        reasonTag: 'multi_query_expansion',
        maxRetries: 0,
        schema: ExpansionSchema,
      }), input.signal);
      input.signal?.throwIfAborted();
      if (r.ok) {
        variants = r.data.queries.filter((q) => q.length > 2 && q.length < 200);
      } else {
        this.stats.expansionFailed++;
      }
    }
    const allQueries = [input.query, ...variants.slice(0, FANOUT_N - 1)];
    this.stats.totalSubQueries += allQueries.length;

    if (allQueries.length === 1) {
      // 没拿到变体 → 退化为单 query
      const results = await abortable(() => this.rag.retrieve({
        ...execution,
        query: input.query,
        tags: input.tags,
        topK,
      }), input.signal);
      return { results, queriesUsed: allQueries, method: 'fallback' };
    }

    // Step 2: 并行 retrieve
    const retrievals = await abortable(() => Promise.allSettled(
      allQueries.map((q) =>
        this.rag.retrieve({
          ...execution,
          query: q,
          tags: input.tags,
          topK: topK * 2, // 多召一些给 RRF 选
          floor: 0.05,
        }),
      ),
    ), input.signal);
    input.signal?.throwIfAborted();

    // Step 3: RRF —— 每个 chunk 在每个 sub-query 里的 rank 累加 1/(k+rank)
    const rrfScores = new Map<string, { score: number; chunk: RetrieveResult }>();
    for (const r of retrievals) {
      if (r.status !== 'fulfilled') continue;
      r.value.forEach((chunk, rank) => {
        const existing = rrfScores.get(chunk.chunkId);
        const addend = 1 / (RRF_K + rank + 1);
        if (existing) {
          existing.score += addend;
        } else {
          rrfScores.set(chunk.chunkId, { score: addend, chunk });
        }
      });
    }

    // Step 4: 按 RRF 排序取 top-K，覆盖原 score 字段方便调用方理解
    const merged = Array.from(rrfScores.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map((e) => ({ ...e.chunk, score: +e.score.toFixed(4) }));

    return { results: merged, queriesUsed: allQueries, method: 'rrf' };
  }

  getStats() {
    return { ...this.stats };
  }
}
