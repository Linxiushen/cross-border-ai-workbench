import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { RagService, RetrieveResult } from './rag.service';
import { ModelRouterService } from '../router/model-router.service';
import { resolveModel } from '../../common/llm-model';
import { abortable } from '../../common/abortable';
import { StructuredOutputService } from '../structured/structured-output.service';
import { retrievalContext, RetrievalExecutionContext } from './retrieval-context';

const PassageSchema = z.object({ passage: z.string().min(40).max(4000) });
const ScoresSchema = z.object({ scores: z.array(z.number().min(0).max(10)).max(20) });

const HYDE_MODEL = resolveModel('claude-haiku-4-5-20251001');      // 假想答案用 Haiku 够便宜够快
const RERANK_MODEL = resolveModel('claude-haiku-4-5-20251001');    // rerank judge 也用 Haiku
const RETRIEVE_OVERSAMPLE = 4;                        // 召回 4×topK 给 rerank 选

const HYDE_PROMPT = `You are helping an AI assistant with information retrieval. Given a user question,
write a HYPOTHETICAL passage that, if it existed in a knowledge base, would perfectly answer the
question. Write in the style of factual documentation — not a question, not "I think", just the
content. ~120 words. Don't disclaim that it's hypothetical; just write the passage.`;

const RERANK_PROMPT = `You are an information-retrieval judge. Given a user question and a list of candidate passages,
score each passage 0-10 by how directly it answers the question.

Output ONLY a JSON object, one line:
{"scores": [<int>, <int>, ...]}

Length must equal the number of candidates. Use 0 for irrelevant, 5 for tangentially related, 10
for direct answer. Don't reward verbosity or keyword overlap — reward semantic match to intent.`;

/**
 * HyDE (Hypothetical Document Embeddings) + LLM rerank.
 *
 * Pipeline:
 *   1. Haiku generates HYPOTHETICAL answer to user question
 *   2. embed(hypothetical) and retrieve oversample × topK candidates (cosine)
 *   3. Haiku reranks candidates against ORIGINAL question, returns top-K
 *
 * 为什么:
 *   - 直接 embed(query) 召回质量经常很差 —— 因为 query 是"短问题"而文档是"长陈述"，
 *     向量空间里它们不在同一区域
 *   - HyDE 让 LLM 写一段"如果存在的话该长啥样"的答案，embed 它去找真实文档 —— 召回质量
 *     在多个 benchmark 上比 naive 高 ~30%
 *   - Rerank：第一阶段 cosine 是 cheap，但精度低；让 LLM judge 看完整文本再打分 —— 解决
 *     "embed 召回 top-5 里有 1-2 个完全不相关"问题
 *
 * 成本: HyDE ~$0.0005 / Rerank ~$0.001 = ~$0.0015 per retrieve（Haiku 两次）
 *
 * Fail-open: HyDE 生成失败 / rerank 失败 → 退化到 naive cosine
 */
@Injectable()
export class HydeRerankService {
  private readonly logger = new Logger(HydeRerankService.name);
  private readonly client: Anthropic | null;
  private stats = { calls: 0, hydeSuccess: 0, rerankSuccess: 0, fallbacks: 0 };

  constructor(
    private readonly rag: RagService,
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly structured?: StructuredOutputService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key, maxRetries: 0, timeout: 60_000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) }) : null;
  }

  /**
   * HyDE + rerank 检索。
   * 主入口给 RAG 工具用 —— 当 query 是"语义问题"而不是关键词时这条管道质量最好。
   */
  async retrieveHydeRerank(input: RetrievalExecutionContext & {
    query: string;
    tags?: string[];
    topK?: number;
  }): Promise<{
    results: RetrieveResult[];
    hydeUsed: boolean;
    rerankUsed: boolean;
  }> {
    input.signal?.throwIfAborted();
    if (input.connectionId && !this.structured) throw new BadRequestException('所选模型的结构化检索服务不可用');
    this.stats.calls++;
    const topK = input.topK ?? 5;
    const execution = retrievalContext(input);

    // ── Stage 1: HyDE
    let hydeAnswer: string | undefined;
    let hydeUsed = false;
    if (input.connectionId || this.client) {
      try {
        let text: string | undefined;
        if (input.connectionId) {
          const res = await abortable(() => this.structured!.completeZod({
            ...execution, system: HYDE_PROMPT, user: input.query,
            schema: PassageSchema, model: 'haiku', maxRetries: 0, reasonTag: 'hyde_query_expansion',
          }), input.signal);
          if (res.ok) text = res.data.passage;
        } else {
          const res = await abortable(() => this.client!.messages.create({
            model: HYDE_MODEL,
            max_tokens: 250,
            system: HYDE_PROMPT,
            messages: [{ role: 'user', content: input.query }],
          }, { signal: input.signal }), input.signal);
          text = res.content.find((c) => c.type === 'text')?.text;
          this.router?.record({
            model: HYDE_MODEL,
            inputTokens: res.usage?.input_tokens ?? 0,
            outputTokens: res.usage?.output_tokens ?? 0,
            tenantId: input.tenantId,
            userId: input.userId,
            routerReason: 'hyde_query_expansion',
          });
        }
        input.signal?.throwIfAborted();
        if (text && text.length > 40) {
          hydeAnswer = text;
          hydeUsed = true;
          this.stats.hydeSuccess++;
        }
      } catch {
        input.signal?.throwIfAborted();
        this.logger.warn('HyDE generation unavailable; using direct retrieval');
        this.stats.fallbacks++;
      }
    }

    // ── Stage 2: oversampled retrieve
    const oversampled = await abortable(() => this.rag.retrieve({
      ...execution,
      query: input.query,
      hydeAnswer,
      tags: input.tags,
      topK: topK * RETRIEVE_OVERSAMPLE,
      floor: 0.03,
    }), input.signal);
    input.signal?.throwIfAborted();
    if (oversampled.length <= topK) {
      // 候选不够多 —— rerank 没意义，直接返
      return { results: oversampled, hydeUsed, rerankUsed: false };
    }

    // ── Stage 3: Rerank
    if (!input.connectionId && !this.client) return { results: oversampled.slice(0, topK), hydeUsed, rerankUsed: false };
    try {
      const userBlock =
        `<question>${input.query.slice(0, 1000)}</question>\n\n` +
        `<candidates>\n` +
        oversampled
          .map((c, i) => `[${i}] ${c.text.slice(0, 600)}`)
          .join('\n---\n') +
        `\n</candidates>\n\nReturn scores for all ${oversampled.length} candidates in order.`;

      let parsed: { scores: number[] } | null = null;
      if (input.connectionId) {
        const res = await abortable(() => this.structured!.completeZod({
          ...execution, system: RERANK_PROMPT, user: userBlock,
          schema: ScoresSchema, model: 'haiku', maxRetries: 0, reasonTag: 'rag_rerank',
        }), input.signal);
        if (res.ok) parsed = res.data;
      } else {
        const res = await abortable(() => this.client!.messages.create({
          model: RERANK_MODEL,
          max_tokens: 200,
          system: RERANK_PROMPT,
          messages: [{ role: 'user', content: userBlock }],
        }, { signal: input.signal }), input.signal);
        const text = res.content.find((c) => c.type === 'text')?.text ?? '';
        const result = ScoresSchema.safeParse(parseJsonLoose(text));
        if (result.success) parsed = result.data;
        this.router?.record({
          model: RERANK_MODEL,
          inputTokens: res.usage?.input_tokens ?? 0,
          outputTokens: res.usage?.output_tokens ?? 0,
          tenantId: input.tenantId,
          userId: input.userId,
          routerReason: 'rag_rerank',
        });
      }
      input.signal?.throwIfAborted();

      if (!parsed?.scores || !Array.isArray(parsed.scores) || parsed.scores.length !== oversampled.length) {
        this.logger.warn(`rerank scores invalid shape — falling back to cosine order`);
        return { results: oversampled.slice(0, topK), hydeUsed, rerankUsed: false };
      }

      const reranked = oversampled
        .map((c, i) => ({ ...c, score: Number(parsed.scores[i]) / 10 || 0 }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
      this.stats.rerankSuccess++;
      return { results: reranked, hydeUsed, rerankUsed: true };
    } catch {
      input.signal?.throwIfAborted();
      this.logger.warn('Reranking unavailable; using retrieval order');
      this.stats.fallbacks++;
      return { results: oversampled.slice(0, topK), hydeUsed, rerankUsed: false };
    }
  }

  getStats() {
    return { ...this.stats };
  }
}

function parseJsonLoose(text: string): any | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
