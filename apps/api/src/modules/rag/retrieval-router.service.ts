import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { StructuredOutputService } from '../structured/structured-output.service';
import { RagService, RetrieveResult } from './rag.service';
import { HydeRerankService } from './hyde-rerank.service';
import { CragService } from './crag.service';
import { FeatureFlagService } from '../flag/feature-flag.service';
import { abortable } from '../../common/abortable';
import { retrievalContext, RetrievalExecutionContext } from './retrieval-context';

const StrategySchema = z.object({
  strategy: z.enum(['none', 'naive', 'hyde', 'crag']),
  reason: z.string(),
});

export type RetrievalStrategy = 'none' | 'naive' | 'hyde' | 'crag';

const CLASSIFY_SYSTEM = `You route a user question to the cheapest retrieval strategy that still answers it well.

Strategies:
- "none": the question is conversational / opinion-only / definitional —— retrieval won't help (greetings, "what do you think", "translate this", "rewrite this")
- "naive": short factoid clearly answerable by keyword match (specific brand name lookup, "what's the SKU of X")
- "hyde": semantic question needing context understanding ("what does our policy say about returns", "how should I price competitively")
- "crag": ambiguous / multi-faceted / requires synthesis ("why is my ad spend not converting", "compare my product to competitors")

Choose the cheapest viable strategy. If unsure between two adjacent levels, pick the cheaper.`;

/**
 * Adaptive Retrieval Router —— 用 Haiku 把每个 query 分到最便宜的可用策略.
 *
 * 哲学:
 *   - 60% query 是闲聊 / 主观 / 无需事实 → none (零检索成本)
 *   - 25% 是直接 factoid → naive (单次 cosine)
 *   - 12% 需语义匹配 → hyde+rerank (~$0.0015)
 *   - 3% 复杂综合 → CRAG (~$0.005)
 *
 * 这比"所有 query 都走 CRAG" 便宜 ~20x，同时质量基本不变（因为简单 query CRAG 也没改善什么）。
 *
 * 调用方式:
 *   knowledge_search 工具加 `auto: true` —— runtime 调 classify() 拿 strategy 再 route
 *   或主 agent 在第 0 turn 调一次 classify() 决定要不要 inject 知识库 hint 到 system prompt
 */
@Injectable()
export class RetrievalRouterService {
  private readonly logger = new Logger(RetrievalRouterService.name);
  private classifyCalls = 0;
  private stats = {
    none: 0,
    naive: 0,
    hyde: 0,
    crag: 0,
    fallbackDefault: 0,
  };

  // Feature flag 名: 控制是否启用 crag —— gating 之前可先观察 crag vs hyde 在真实流量下的差异
  // variants 期望: ['enabled','disabled']；disabled 时 crag 分类自动降级 hyde
  private readonly CRAG_FLAG_KEY = 'rag_strategy_crag_enabled';
  private readonly NONE_FLAG_KEY = 'rag_strategy_none_enabled';

  constructor(
    @Optional() private readonly structured?: StructuredOutputService,
    @Optional() private readonly rag?: RagService,
    @Optional() private readonly hyde?: HydeRerankService,
    @Optional() private readonly crag?: CragService,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  /**
   * 按 feature flag 把分类器选定的 strategy 降级（如果 flag 关闭则路径不可用）.
   * 这让 ops 可以"先 100% off → 灰度 10% → 全量"的方式上线新策略，而不是直接 100% 部署。
   */
  private async applyFeatureFlags(
    strategy: RetrievalStrategy,
    subject: { tenantId?: string; userId?: string },
  ): Promise<{ strategy: RetrievalStrategy; gated: boolean }> {
    if (!this.flags) return { strategy, gated: false };

    if (strategy === 'crag') {
      const r = await this.flags.evaluate(this.CRAG_FLAG_KEY, subject).catch(() => null);
      // flag 显式 disabled 才降级；缺失 flag 视为允许 (保持向后兼容)
      if (r && !r.enabled) {
        this.logger.debug(`crag strategy gated off by flag for subject ${subject.userId ?? subject.tenantId}`);
        return { strategy: 'hyde', gated: true };
      }
    }
    if (strategy === 'none') {
      const r = await this.flags.evaluate(this.NONE_FLAG_KEY, subject).catch(() => null);
      // 如果 ops 不信任 "none" 决策（确实可能误判），可以 flag off → 强制起码做 naive 检索
      if (r && !r.enabled) {
        this.logger.debug(`none strategy gated off → forced naive`);
        return { strategy: 'naive', gated: true };
      }
    }
    return { strategy, gated: false };
  }

  /**
   * 分类一个 query 应该走哪种策略.
   * Fail-open: 没有 structured / 调用失败 → 默认 hyde (适中)。
   */
  async classify(query: string, execution?: RetrievalExecutionContext): Promise<{ strategy: RetrievalStrategy; reason: string }> {
    execution?.signal?.throwIfAborted();
    if (execution?.connectionId && !this.structured) throw new BadRequestException('所选模型的结构化检索服务不可用');
    this.classifyCalls += 1;
    if (!this.structured || !query || query.length < 3) {
      this.stats.fallbackDefault++;
      return { strategy: 'hyde', reason: 'structured service unavailable — defaulting to hyde' };
    }
    // 短输入直接 naive，连分类的 token 都省
    if (query.length < 25 && !/[?？]/.test(query)) {
      this.stats.naive++;
      return { strategy: 'naive', reason: 'short keyword-style input → naive' };
    }
    const r = await abortable(() => this.structured!.completeZod({
      ...execution,
      system: CLASSIFY_SYSTEM,
      user: `<question>${query.slice(0, 800)}</question>`,
      model: 'haiku',
      reasonTag: 'retrieval_router_classify',
      maxRetries: 0,
      schema: StrategySchema,
    }), execution?.signal);
    execution?.signal?.throwIfAborted();
    if (!r.ok) {
      this.stats.fallbackDefault++;
      return { strategy: 'hyde', reason: 'classifier unavailable — defaulting to hyde' };
    }
    this.stats[r.data.strategy]++;
    return { strategy: r.data.strategy, reason: r.data.reason };
  }

  /**
   * 一站式: 分类 + 按策略执行 retrieve.
   * 返回的 results 可能是空 (strategy=none) 或 0..topK 个.
   */
  async retrieveAdaptive(input: RetrievalExecutionContext & {
    query: string;
    tags?: string[];
    topK?: number;
  }): Promise<{
    strategy: RetrievalStrategy;
    classifiedAs: RetrievalStrategy;
    gated: boolean;
    reason: string;
    results: RetrieveResult[];
    confidence?: 'high' | 'medium' | 'low';
  }> {
    input.signal?.throwIfAborted();
    const execution = retrievalContext(input);
    const { strategy: classifiedAs, reason: classifyReason } = await this.classify(input.query, execution);
    input.signal?.throwIfAborted();
    // FeatureFlag gating —— 决策完后看 flag 是否允许该策略
    const { strategy, gated } = await abortable(() => this.applyFeatureFlags(classifiedAs, {
      tenantId: input.tenantId,
      userId: input.userId,
    }), input.signal);
    input.signal?.throwIfAborted();
    const reason = gated ? `${classifyReason} (gated → ${strategy})` : classifyReason;
    const topK = input.topK ?? 5;
    switch (strategy) {
      case 'none':
        return { strategy, classifiedAs, gated, reason, results: [] };
      case 'naive': {
        const r = this.rag
          ? await abortable(() => this.rag!.retrieve({ ...execution, query: input.query, tags: input.tags, topK }), input.signal)
          : [];
        return { strategy, classifiedAs, gated, reason, results: r };
      }
      case 'hyde': {
        const r = this.hyde
          ? await abortable(() => this.hyde!.retrieveHydeRerank({ ...execution, query: input.query, tags: input.tags, topK }), input.signal)
          : { results: [] };
        return { strategy, classifiedAs, gated, reason, results: r.results };
      }
      case 'crag': {
        const r = this.crag
          ? await abortable(() => this.crag!.retrieve({ ...execution, query: input.query, tags: input.tags, topK }), input.signal)
          : { results: [], confidence: 'low' as const };
        return { strategy, classifiedAs, gated, reason, results: r.results, confidence: r.confidence };
      }
    }
  }

  getStats() {
    return { ...this.stats, total: this.classifyCalls };
  }
}
