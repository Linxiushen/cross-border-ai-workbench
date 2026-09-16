import { Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { ModelRouterService } from '../router/model-router.service';
import { resolveModel } from '../../common/llm-model';

const DEFAULT_TEMPERATURES = [0.2, 0.5, 0.8];
const DEFAULT_MODEL = resolveModel('claude-sonnet-4-6');

export interface SelfConsistencyInput {
  system: string;
  user: string;
  /** 跑几次 —— 必须 ≥ 2，默认 3 */
  n?: number;
  /** 每次的 temperature —— 默认 [0.2, 0.5, 0.8] 覆盖保守/中庸/发散 */
  temperatures?: number[];
  /** 答案标签：模型被要求把最终答案放在 <answer>X</answer> 标签里 —— 我们提取标签内容做投票 */
  answerTag?: string;
  /** 大小写归一化（默认 true：投票时不分大小写） */
  caseInsensitive?: boolean;
  /** 模型档位，默认 sonnet —— self-consistency 在 reasoning 题上才有意义 */
  model?: 'haiku' | 'sonnet' | 'opus';
  tenantId?: string;
  userId?: string;
  reasonTag?: string;
}

export interface SelfConsistencyResult {
  /** 多数投票答案 */
  answer: string;
  /** votes 数 / N */
  confidence: number;
  /** 全部跑出的答案（含投票数） */
  ballots: Array<{ answer: string; temp: number; rawText: string }>;
  /** 是否 unanimous（全票通过 = 真的有把握） */
  unanimous: boolean;
  /** 总 token 消耗 */
  totalInputTokens: number;
  totalOutputTokens: number;
}

const TIER_TO_MODEL = {
  haiku: resolveModel('claude-haiku-4-5-20251001'),
  sonnet: resolveModel('claude-sonnet-4-6'),
  opus: resolveModel('claude-opus-4-7'),
};

/**
 * Self-Consistency (Wang et al. 2022) — 让 LLM 用不同温度并行跑 N 次，多数投票得最终答案.
 *
 * 算法:
 *   1. 并行 N 次 messages.create()，不同 temperature
 *   2. 从每次回复里抽 <answer>X</answer> 标签内容（normalize 大小写/空白）
 *   3. 计数 → 最多票数胜出
 *   4. unanimous (N/N) = 高置信；多数 (>50%) = 中等；plurality (<50% 但最多) = 低
 *
 * 适用场景:
 *   - 分类决策（"这条评论是正面/负面/中性？"）
 *   - 数值答案（"这个 ASIN 的目标月销量该定多少？"）
 *   - 多选题（推荐 3 选 1）
 *
 * 不适用:
 *   - 开放式文案生成（每次都不同的合理输出，投票无意义）
 *   - tool calling 决策（用 StructuredOutputService 更准）
 *
 * 成本: N × 单次 Sonnet 调用 —— 比单次贵 N 倍，但准确率经常从 70% → 90%+，关键决策值
 */
@Injectable()
export class SelfConsistencyService {
  private readonly logger = new Logger(SelfConsistencyService.name);
  private readonly client: Anthropic | null;
  private stats = { calls: 0, unanimous: 0, majority: 0, plurality: 0 };

  constructor(@Optional() private readonly router?: ModelRouterService) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  async complete(input: SelfConsistencyInput): Promise<SelfConsistencyResult | { error: string }> {
    if (!this.client) return { error: 'ANTHROPIC_API_KEY missing' };
    this.stats.calls++;
    const n = Math.max(2, Math.min(input.n ?? 3, 7));
    const temps = (input.temperatures ?? DEFAULT_TEMPERATURES).slice(0, n);
    while (temps.length < n) temps.push(DEFAULT_TEMPERATURES[temps.length % DEFAULT_TEMPERATURES.length]);
    const model = TIER_TO_MODEL[input.model ?? 'sonnet'];
    const answerTag = input.answerTag ?? 'answer';
    const caseInsensitive = input.caseInsensitive !== false;

    // 在 system 末尾追加"把最终答案放在 <answer>...</answer> 里"的指令
    const augmentedSystem = `${input.system}\n\nIMPORTANT: After your reasoning, put your final answer in this exact tag: <${answerTag}>YOUR ANSWER</${answerTag}>. The tag content should be concise (just the answer, no explanation inside it).`;

    // 并行跑 N 次
    const ballots: Array<{ answer: string; temp: number; rawText: string }> = [];
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    const results = await Promise.allSettled(
      temps.map(async (temp) => {
        const res = await this.client!.messages.create({
          model,
          max_tokens: 1500,
          system: augmentedSystem,
          temperature: temp,
          messages: [{ role: 'user', content: input.user }],
        });
        const textBlock = res.content.find((c: any) => c.type === 'text') as any;
        const text: string = textBlock?.text ?? '';
        totalInputTokens += res.usage?.input_tokens ?? 0;
        totalOutputTokens += res.usage?.output_tokens ?? 0;
        this.router?.record({
          model,
          inputTokens: res.usage?.input_tokens ?? 0,
          outputTokens: res.usage?.output_tokens ?? 0,
          tenantId: input.tenantId,
          userId: input.userId,
          routerReason: input.reasonTag ?? 'self_consistency',
        });
        const answer = extractAnswer(text, answerTag);
        return { answer, temp, rawText: text };
      }),
    );

    for (const r of results) {
      if (r.status === 'fulfilled' && r.value.answer) ballots.push(r.value);
    }

    if (ballots.length === 0) {
      return { error: 'all attempts failed to produce answer tag' };
    }

    // 计票
    const votes = new Map<string, number>();
    for (const b of ballots) {
      const key = caseInsensitive ? b.answer.toLowerCase().trim() : b.answer.trim();
      votes.set(key, (votes.get(key) ?? 0) + 1);
    }
    let bestAnswer = '';
    let bestCount = 0;
    for (const [a, c] of votes) {
      if (c > bestCount) { bestAnswer = a; bestCount = c; }
    }
    // 用原始大小写返回（找匹配 bestAnswer 的第一票）
    const finalAnswer = ballots.find((b) => {
      const k = caseInsensitive ? b.answer.toLowerCase().trim() : b.answer.trim();
      return k === bestAnswer;
    })?.answer ?? bestAnswer;

    const unanimous = bestCount === ballots.length;
    const majority = bestCount > ballots.length / 2;
    if (unanimous) this.stats.unanimous++;
    else if (majority) this.stats.majority++;
    else this.stats.plurality++;

    return {
      answer: finalAnswer,
      confidence: bestCount / ballots.length,
      ballots,
      unanimous,
      totalInputTokens,
      totalOutputTokens,
    };
  }

  getStats() {
    return { ...this.stats };
  }
}

function extractAnswer(text: string, tag: string): string {
  // 抓最后一个 <tag>...</tag>（防 LLM 写多个）
  const regex = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi');
  let last = '';
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) last = m[1];
  return last.trim();
}
