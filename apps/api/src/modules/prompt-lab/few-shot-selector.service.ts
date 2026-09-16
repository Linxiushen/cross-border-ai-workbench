import { Injectable, Logger } from '@nestjs/common';
import { EmbeddingService } from '../embedding/embedding.service';
import { TemplateEngineService } from './template-engine.service';

/**
 * FewShotSelectorService —— 动态少样本示例选择
 *
 * 问题：固定塞 5 个 few-shot 例子既浪费 token 又可能跟当前 query 不相关。
 * 方案：给一个"示例池"，对当前 query 做语义检索 + 多样性重排，挑 top-k 最相关且互不冗余的例子。
 *
 * 算法 = kNN 召回 + MMR（Maximal Marginal Relevance）重排:
 *   score(e) = λ · sim(query, e) − (1−λ) · max_{s∈selected} sim(e, s)
 *   λ 高 → 偏相关；λ 低 → 偏多样。逐个贪心选，直到 k 个或耗尽 token 预算。
 *
 * 这是 RAG 同款思路用在 prompt 工程上 —— 例子也是"检索增强"的一种。
 */

export interface FewShotExample {
  id: string;
  /** 用于相似度匹配的文本（通常是 example 的 input/问题） */
  input: string;
  /** 期望输出（拼进 prompt 的 demonstration） */
  output: string;
  /** 可选标签，用于过滤（如只取某 channel 的例子） */
  tags?: string[];
  /** 预计算的 embedding（省去每次重算） */
  embedding?: number[];
}

export interface SelectOptions {
  k?: number;
  /** MMR 相关性/多样性权衡，0..1，默认 0.7 */
  lambda?: number;
  /** token 预算（拼接后的 demonstration 总量上限） */
  maxTokens?: number;
  /** 只在带这些 tag 的例子里选 */
  filterTags?: string[];
  /** 相似度下限，低于此分的不要（避免硬塞无关例子） */
  minSimilarity?: number;
}

export interface SelectedExample extends FewShotExample {
  similarity: number;
  mmrScore: number;
}

@Injectable()
export class FewShotSelectorService {
  private readonly logger = new Logger(FewShotSelectorService.name);

  constructor(
    private readonly embeddings: EmbeddingService,
    private readonly engine: TemplateEngineService,
  ) {}

  /** 给一批例子预计算 embedding（建池时调用一次，结果可持久化到 example.embedding） */
  async embedPool(pool: FewShotExample[]): Promise<FewShotExample[]> {
    const need = pool.filter((e) => !e.embedding);
    if (need.length === 0) return pool;
    const vecs = await this.embeddings.embedBatch(need.map((e) => e.input));
    need.forEach((e, i) => (e.embedding = vecs[i]));
    return pool;
  }

  /**
   * 为 query 选 top-k 例子。pool 里没 embedding 的会即时补算。
   */
  async select(query: string, pool: FewShotExample[], opts: SelectOptions = {}): Promise<SelectedExample[]> {
    const k = opts.k ?? 3;
    const lambda = clamp(opts.lambda ?? 0.7, 0, 1);
    const minSim = opts.minSimilarity ?? 0;

    let candidates = pool;
    if (opts.filterTags && opts.filterTags.length > 0) {
      const want = new Set(opts.filterTags);
      candidates = candidates.filter((e) => (e.tags ?? []).some((t) => want.has(t)));
    }
    if (candidates.length === 0) return [];

    await this.embedPool(candidates);
    const qVec = await this.embeddings.embed(query);

    // 1) 相关性打分
    const scored = candidates.map((e) => ({
      ex: e,
      sim: this.embeddings.cosineSimilarity(qVec, e.embedding!),
    }));
    const pool2 = scored.filter((s) => s.sim >= minSim).sort((a, b) => b.sim - a.sim);
    if (pool2.length === 0) return [];

    // 2) MMR 贪心重排
    const selected: SelectedExample[] = [];
    const remaining = [...pool2];
    let usedTokens = 0;

    while (selected.length < k && remaining.length > 0) {
      let bestIdx = 0;
      let bestScore = -Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        let maxSimToSelected = 0;
        for (const s of selected) {
          const sim = this.embeddings.cosineSimilarity(cand.ex.embedding!, s.embedding!);
          if (sim > maxSimToSelected) maxSimToSelected = sim;
        }
        const mmr = lambda * cand.sim - (1 - lambda) * maxSimToSelected;
        if (mmr > bestScore) {
          bestScore = mmr;
          bestIdx = i;
        }
      }
      const [chosen] = remaining.splice(bestIdx, 1);

      // token 预算检查
      if (opts.maxTokens) {
        const cost = this.engine.estimateTokens(chosen.ex.input + chosen.ex.output);
        if (usedTokens + cost > opts.maxTokens && selected.length > 0) break;
        usedTokens += cost;
      }

      selected.push({ ...chosen.ex, similarity: +chosen.sim.toFixed(4), mmrScore: +bestScore.toFixed(4) });
    }

    return selected;
  }

  /**
   * 把选中的例子渲染成可拼进 prompt 的 demonstration 文本块。
   * 默认 XML 风格（Anthropic 友好）；可传自定义模板，块内可用 {{input}} {{output}} {{@index}}。
   */
  renderExamples(examples: SelectedExample[], template?: string): string {
    if (examples.length === 0) return '';
    const tpl =
      template ??
      `<example index="{{@index}}">\n<input>{{input}}</input>\n<output>{{output}}</output>\n</example>`;
    return examples
      .map((e, i) =>
        this.engine.render(tpl, { input: e.input, output: e.output, '@index': i }, { escapeInjection: false }).text,
      )
      .join('\n');
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
