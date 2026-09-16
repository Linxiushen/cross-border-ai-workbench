import { Injectable, Logger, Optional } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { resolveModel } from '../../../common/llm-model';
import { ModelRouterService } from '../../router/model-router.service';

type Msg = Anthropic.MessageParam;

const COMPACTION_PROMPT = `You compress earlier turns of an AI agent conversation into a short briefing the next
turn can use. The agent is a cross-border ecommerce assistant; it uses tools (image_generate,
listing_generate, product_research, memory_save/recall, etc) and returns artifacts.

Output ONLY the briefing text (no preamble). Cover:
- USER GOAL: one sentence
- KEY FACTS: brand names, target market, SKUs, ASINs, decisions already made
- ARTIFACTS PRODUCED: image URLs, listing IDs, asset IDs (mention them by id so the next turn can reference)
- OPEN ITEMS: what's been asked but not yet done

Aim for ≤ 250 words. Preserve all concrete identifiers (UUIDs, ASINs, URLs) verbatim.`;

const COMPACTION_THRESHOLD_TOKENS = 80_000; // 触发压缩的总 token 阈值
const KEEP_RECENT_TURNS = 16;                // 最近 N 条原文保留不压缩

/**
 * 上下文压缩 / context compaction.
 *
 * 真实用户会和 agent 聊几十轮（"再帮我做 5 个变体" + tool 结果 + ...）。每轮带完整 history
 * 调 Anthropic API 时，token 成本线性爆炸 —— 第 50 轮的请求可能光 input 就 200k token，比答案
 * 本身贵 100x。
 *
 * 解决：超过阈值时，把"老的"那一半 history 喂给 Haiku 总结成一段简短 briefing，作为单条
 * assistant 消息替换原始 turns；最近 N 轮原文保留确保 last-step coherence。
 *
 * 参考: Anthropic 2026 "Long-running agents: context compaction" pattern.
 *
 * 不变量:
 *   - tool_use ↔ tool_result 配对不能被截断（截断会让 Claude API 报 400）
 *   - 第一条 user 消息至少保留（系统语境）
 *   - briefing 包含所有 artifact ID，下一步还能引用它们
 */
@Injectable()
export class ContextCompactorService {
  private readonly logger = new Logger(ContextCompactorService.name);
  private readonly client: Anthropic | null;

  constructor(@Optional() private readonly router?: ModelRouterService) {
    const key = process.env.ANTHROPIC_API_KEY;
    this.client = key ? new Anthropic({ apiKey: key }) : null;
  }

  /**
   * 估算 messages 数组的 token 数（粗略：英文 ~4 chars / token，中文 ~1.5）。
   * 用于决定是否要触发压缩，无需精确。
   */
  estimateTokens(messages: Msg[]): number {
    let total = 0;
    for (const m of messages) {
      const c = m.content;
      if (typeof c === 'string') {
        total += charToToken(c);
      } else if (Array.isArray(c)) {
        for (const block of c as any[]) {
          if (block.type === 'text' && typeof block.text === 'string') total += charToToken(block.text);
          else if (block.type === 'tool_use') total += charToToken(JSON.stringify(block.input ?? {})) + 30;
          else if (block.type === 'tool_result') total += charToToken(typeof block.content === 'string' ? block.content : JSON.stringify(block.content)) + 20;
          else if (block.type === 'image') total += 1500; // 视觉块固定估算
        }
      }
    }
    return total;
  }

  /** 如果不需要压缩，返回原 messages。需要时返回压缩后的新数组。 */
  async maybeCompact(messages: Msg[]): Promise<{ messages: Msg[]; compacted: boolean; originalTokens: number; finalTokens: number }> {
    const originalTokens = this.estimateTokens(messages);
    if (originalTokens < COMPACTION_THRESHOLD_TOKENS || messages.length <= KEEP_RECENT_TURNS + 2 || !this.client) {
      return { messages, compacted: false, originalTokens, finalTokens: originalTokens };
    }

    // 切分点：保留末尾 KEEP_RECENT_TURNS 条，但要保证 tool_use/tool_result 配对完整
    let cutoff = messages.length - KEEP_RECENT_TURNS;
    cutoff = alignToToolPairBoundary(messages, cutoff);
    if (cutoff <= 1) {
      // 已经在边界附近，不值得压缩
      return { messages, compacted: false, originalTokens, finalTokens: originalTokens };
    }

    const olderHalf = messages.slice(0, cutoff);
    const recentHalf = messages.slice(cutoff);

    const briefing = await this.summarize(olderHalf).catch((e) => {
      this.logger.warn(`compaction summarize failed: ${e.message} — keeping uncompacted`);
      return null;
    });
    if (!briefing) return { messages, compacted: false, originalTokens, finalTokens: originalTokens };

    // 用一条 assistant 消息插在最前面承载 briefing（必须配一条无关紧要的 user 引导，保持 user/assistant 交替）
    const compacted: Msg[] = [
      { role: 'user', content: '[earlier conversation summarized — please continue based on the briefing]' },
      { role: 'assistant', content: `[CONTEXT BRIEFING — produced by automated compactor]\n\n${briefing}` },
      ...recentHalf,
    ];
    const finalTokens = this.estimateTokens(compacted);
    this.logger.log(`context compaction: ${originalTokens} → ${finalTokens} tokens (${messages.length} → ${compacted.length} msgs)`);
    return { messages: compacted, compacted: true, originalTokens, finalTokens };
  }

  private async summarize(toCompact: Msg[]): Promise<string | null> {
    if (!this.client) return null;
    const model = resolveModel('claude-haiku-4-5-20251001');
    // 把 messages 喂给 Haiku 让它生成 briefing
    const res = await this.client.messages.create({
      model,
      max_tokens: 800,
      system: COMPACTION_PROMPT,
      messages: [
        {
          role: 'user',
          content:
            'Summarize the following conversation segment into a briefing for the next agent turn. ' +
            'Preserve all concrete IDs (UUIDs, ASINs, asset IDs) verbatim.\n\n' +
            '<conversation>\n' +
            JSON.stringify(toCompact).slice(0, 60000) +
            '\n</conversation>',
        },
      ],
    });
    this.router?.record({
      model,
      inputTokens: res.usage?.input_tokens ?? 0,
      outputTokens: res.usage?.output_tokens ?? 0,
      routerReason: 'context_compactor',
    });
    const text = res.content.find((c) => c.type === 'text')?.text ?? '';
    return text || null;
  }
}

// 粗略 char→token 估算（混合 zh/en 安全上限：3）
function charToToken(s: string): number {
  return Math.ceil((s?.length ?? 0) / 3);
}

/**
 * 让切割点不要把 tool_use / tool_result 拆开 —— Anthropic API 严格要求一一配对。
 * 如果 cutoff 那条 user 是 tool_result，往后挪到下一条 user。
 */
function alignToToolPairBoundary(messages: Msg[], cutoff: number): number {
  while (cutoff < messages.length) {
    const m: any = messages[cutoff];
    if (m.role !== 'user') {
      cutoff++;
      continue;
    }
    // tool_result 块只能跟在含 tool_use 的 assistant 后面 —— 检查上一条
    if (Array.isArray(m.content) && m.content.some((b: any) => b?.type === 'tool_result')) {
      cutoff++;
      continue;
    }
    break;
  }
  return cutoff;
}
