import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { RagService, RetrieveResult } from './rag.service';
import { HydeRerankService } from './hyde-rerank.service';
import { ModelRouterService } from '../router/model-router.service';
import { StructuredOutputService } from '../structured/structured-output.service';
import { resolveModel } from '../../common/llm-model';
import { abortable } from '../../common/abortable';
import { retrievalContext, RetrievalExecutionContext } from './retrieval-context';

const JudgeSchema = z.object({
  verdict: z.enum(['ok', 'weak', 'irrelevant']),
  reason: z.string(),
});
const RewriteSchema = z.object({
  queries: z.array(z.string()).max(5),
});

const JUDGE_MODEL = resolveModel('claude-haiku-4-5-20251001');
const REWRITE_MODEL = resolveModel('claude-haiku-4-5-20251001');
const REWRITE_VARIANTS = 3;
const RELEVANCE_FLOOR_AVG = 0.45;       // top-K 平均 < 0.45 触发 corrective
const RELEVANCE_FLOOR_TOP = 0.55;       // top-1 < 0.55 也触发

const JUDGE_PROMPT = `You decide if a set of retrieved passages adequately answers a user's question.

Output ONLY a JSON object on one line:
{"verdict": "ok" | "weak" | "irrelevant", "reason": "<one sentence>"}

- "ok": at least one passage directly addresses the question
- "weak": passages are topically related but don't directly answer
- "irrelevant": passages are off-topic or empty`;

const REWRITE_PROMPT = `You write alternative search queries that might retrieve better passages from a knowledge base.

Given the original question, output ${REWRITE_VARIANTS} alternative phrasings that:
- Express the same information need differently (different keywords, more specific, more general)
- Match how a knowledge-base author might phrase the topic
- Stay short (≤ 15 words each)

Output ONLY a JSON object on one line:
{"queries": ["q1", "q2", "q3"]}`;

/**
 * CRAG (Corrective Retrieval-Augmented Generation)
 *   Paper: "Corrective Retrieval Augmented Generation" (Yan et al. 2024)
 *
 * 算法:
 *   1. 先用 HyDE+rerank 跑一次正常检索
 *   2. Haiku judge 评估结果是 ok / weak / irrelevant
 *   3a. ok → 直接返
 *   3b. weak/irrelevant → query rewrite 出 N 个变体，每个跑 retrieve，merge + 去重 + 再 rerank
 *   3c. 仍然差 → 标记 "low_confidence"（生产可在此接 web search fallback）
 *
 * 为什么不总是 CRAG:
 *   - judge + rewrite + 多次 retrieve = 多花 5-10x token
 *   - 大多数 query naive RAG 就够，只在质量明显差时启用 corrective 路径
 *
 * Fail-open: 任何 LLM 失败 → 退化到 HyDE 结果
 */
@Injectable()
export class CragService {
  private readonly logger = new Logger(CragService.name);
  private readonly client: Anthropic | null;
  private stats = {
    calls: 0,
    judgeOk: 0,
    judgeWeak: 0,
    judgeIrrelevant: 0,
    correctiveTriggered: 0,
    correctiveImproved: 0,
    lowConfidenceReturned: 0,
  };

  constructor(
    private readonly rag: RagService,
    private readonly hyde: HydeRerankService,
    @Optional() private readonly router?: ModelRouterService,
    @Optional() private readonly structured?: StructuredOutputService,
  ) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key, maxRetries: 0, timeout: 60_000, ...(process.env.ANTHROPIC_BASE_URL ? { baseURL: process.env.ANTHROPIC_BASE_URL } : {}) }) : null;
  }

  /**
   * 主入口: corrective retrieval.
   * 返回结构里包含 `confidence` 让调用方知道结果可不可信。
   */
  async retrieve(input: RetrievalExecutionContext & {
    query: string;
    tags?: string[];
    topK?: number;
  }): Promise<{
    results: RetrieveResult[];
    confidence: 'high' | 'medium' | 'low';
    corrective: boolean;
    rewrites?: string[];
    judgeVerdict?: 'ok' | 'weak' | 'irrelevant';
  }> {
    input.signal?.throwIfAborted();
    if (input.connectionId && !this.structured) throw new BadRequestException('所选模型的结构化检索服务不可用');
    this.stats.calls++;
    const topK = input.topK ?? 5;
    const execution = retrievalContext(input);

    // ── Step 1: 正常 HyDE+rerank
    const initial = await abortable(() => this.hyde.retrieveHydeRerank({
      ...execution,
      query: input.query,
      tags: input.tags,
      topK,
    }), input.signal);
    input.signal?.throwIfAborted();

    if (initial.results.length === 0) {
      this.stats.judgeIrrelevant++;
      return { results: [], confidence: 'low', corrective: false, judgeVerdict: 'irrelevant' };
    }

    // ── Step 2: 快速 heuristic 检查 —— 平均分 / top-1 分太低就 corrective
    const avgScore = initial.results.reduce((s, r) => s + r.score, 0) / initial.results.length;
    const topScore = initial.results[0].score;
    let needCorrective = avgScore < RELEVANCE_FLOOR_AVG || topScore < RELEVANCE_FLOOR_TOP;

    // 分数较 OK 时仍让 judge 评一下，避免 cosine 高但语义错配的边角情况
    let verdict: 'ok' | 'weak' | 'irrelevant' = 'ok';
    if ((input.connectionId || this.client) && !needCorrective) {
      verdict = await this.judge(input.query, initial.results, execution).catch(() => { input.signal?.throwIfAborted(); return 'ok' as const; });
      input.signal?.throwIfAborted();
      if (verdict === 'ok') this.stats.judgeOk++;
      else if (verdict === 'weak') this.stats.judgeWeak++;
      else this.stats.judgeIrrelevant++;
      needCorrective = verdict !== 'ok';
    } else if (needCorrective) {
      verdict = avgScore < 0.3 ? 'irrelevant' : 'weak';
    }

    if (!needCorrective) {
      return { results: initial.results, confidence: 'high', corrective: false, judgeVerdict: verdict };
    }

    // ── Step 3: Corrective —— query rewrite + 多源 merge
    this.stats.correctiveTriggered++;
    const rewrites = await this.rewriteQuery(input.query, execution).catch(() => { input.signal?.throwIfAborted(); return []; });
    input.signal?.throwIfAborted();
    if (rewrites.length === 0) {
      // rewrite 失败，返原始结果带低置信度
      this.stats.lowConfidenceReturned++;
      return {
        results: initial.results,
        confidence: 'low',
        corrective: true,
        judgeVerdict: verdict,
      };
    }

    // 多次 retrieve 后 merge：用 chunkId 去重，保留每个 chunk 的最高分
    const merged = new Map<string, RetrieveResult>();
    for (const r of initial.results) merged.set(r.chunkId, r);
    for (const rq of rewrites) {
      input.signal?.throwIfAborted();
      try {
        const res = await abortable(() => this.rag.retrieve({
          ...execution,
          query: rq,
          tags: input.tags,
          topK: topK * 2,
          floor: 0.05,
        }), input.signal);
        input.signal?.throwIfAborted();
        for (const r of res) {
          const existing = merged.get(r.chunkId);
          if (!existing || r.score > existing.score) merged.set(r.chunkId, r);
        }
      } catch {
        input.signal?.throwIfAborted();
        this.logger.debug('Rewritten query retrieval unavailable');
      }
    }

    const reranked = Array.from(merged.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    // 第二次 judge 看 corrective 是否真的改善了
    let finalVerdict: 'ok' | 'weak' | 'irrelevant' = 'weak';
    if ((input.connectionId || this.client) && reranked.length > 0) {
      finalVerdict = await this.judge(input.query, reranked, execution).catch(() => { input.signal?.throwIfAborted(); return 'weak' as const; });
    }
    input.signal?.throwIfAborted();
    const improved = finalVerdict === 'ok';
    if (improved) this.stats.correctiveImproved++;
    else this.stats.lowConfidenceReturned++;

    return {
      results: reranked,
      confidence: improved ? 'high' : reranked.length > 0 ? 'medium' : 'low',
      corrective: true,
      rewrites,
      judgeVerdict: finalVerdict,
    };
  }

  private async judge(query: string, results: RetrieveResult[], execution: RetrievalExecutionContext): Promise<'ok' | 'weak' | 'irrelevant'> {
    execution.signal?.throwIfAborted();
    const userBlock =
      `<question>${query.slice(0, 800)}</question>\n\n` +
      `<passages>\n` +
      results.slice(0, 5).map((r, i) => `[${i}] ${r.text.slice(0, 400)}`).join('\n---\n') +
      `\n</passages>`;

    if (this.structured) {
      const r = await abortable(() => this.structured!.completeZod({
        ...execution,
        system: JUDGE_PROMPT,
        user: userBlock,
        model: 'haiku',
        reasonTag: 'crag_judge',
        maxRetries: 0,
        schema: JudgeSchema,
      }), execution.signal);
      execution.signal?.throwIfAborted();
      return r.ok ? r.data.verdict : 'ok';
    }

    // Fallback path
    if (execution.connectionId || !this.client) return 'ok';
    const res = await abortable(() => this.client!.messages.create({
      model: JUDGE_MODEL,
      max_tokens: 100,
      system: JUDGE_PROMPT,
      messages: [{ role: 'user', content: userBlock }],
    }, { signal: execution.signal }), execution.signal);
    execution.signal?.throwIfAborted();
    const text = res.content.find((c) => c.type === 'text')?.text ?? '';
    const parsed = parseJsonLoose(text);
    this.router?.record({
      model: JUDGE_MODEL,
      inputTokens: res.usage?.input_tokens ?? 0,
      outputTokens: res.usage?.output_tokens ?? 0,
      routerReason: 'crag_judge_fallback',
      tenantId: execution.tenantId,
      userId: execution.userId,
    });
    const v = parsed?.verdict;
    return v === 'ok' || v === 'weak' || v === 'irrelevant' ? v : 'ok';
  }

  private async rewriteQuery(query: string, execution: RetrievalExecutionContext): Promise<string[]> {
    execution.signal?.throwIfAborted();
    if (this.structured) {
      const r = await abortable(() => this.structured!.completeZod({
        ...execution,
        system: REWRITE_PROMPT,
        user: `Question: ${query.slice(0, 400)}`,
        model: 'haiku',
        reasonTag: 'crag_rewrite',
        maxRetries: 0,
        schema: RewriteSchema,
      }), execution.signal);
      execution.signal?.throwIfAborted();
      if (r.ok) {
        return r.data.queries
          .filter((q) => q.length > 3 && q.length < 200)
          .slice(0, REWRITE_VARIANTS);
      }
    }

    // Fallback path
    if (execution.connectionId || !this.client) return [];
    const res = await abortable(() => this.client!.messages.create({
      model: REWRITE_MODEL,
      max_tokens: 200,
      system: REWRITE_PROMPT,
      messages: [{ role: 'user', content: `Question: ${query.slice(0, 400)}` }],
    }, { signal: execution.signal }), execution.signal);
    execution.signal?.throwIfAborted();
    const text = res.content.find((c) => c.type === 'text')?.text ?? '';
    const parsed = parseJsonLoose(text);
    this.router?.record({
      model: REWRITE_MODEL,
      inputTokens: res.usage?.input_tokens ?? 0,
      outputTokens: res.usage?.output_tokens ?? 0,
      routerReason: 'crag_rewrite_fallback',
      tenantId: execution.tenantId,
      userId: execution.userId,
    });
    if (!parsed?.queries || !Array.isArray(parsed.queries)) return [];
    return parsed.queries
      .filter((q: any) => typeof q === 'string' && q.length > 3 && q.length < 200)
      .slice(0, REWRITE_VARIANTS);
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
