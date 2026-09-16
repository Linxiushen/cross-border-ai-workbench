import { Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { StructuredOutputService } from '../../structured/structured-output.service';

/**
 * GroundingJudgeService — 检查 assistant 最终回复中具体数字 / ASIN 是否能在
 * 之前的 tool_result 文本里找到。专门用来防 LLM(Qwen/DeepSeek 等) 编造 BSR / 搜索量 /
 * 价格等关键卖家决策数字。
 *
 * 工作流：
 *   1. 从 assistant text 抽出 "可疑事实 token"（≥2 位数字 / B0xxxxxxxx ASIN）
 *   2. 如果 tool_result 总长 > 400 chars（说明确实有数据可对账），先做一遍
 *      cheap 字符串包含检查：哪些 token 在 tool_result haystack 里没出现
 *   3. 如果命中率 < 0.6 → 调用 StructuredOutput judge（Haiku，便宜）做最终裁决：
 *      返回 { score, unsupported }，runtime 据此发 low_grounding 事件 + 触发 1 次 retry
 *
 * 由 REFLEXION_ON_FACTS=true 控制开关，默认 OFF 避免无差别烧 token。
 *
 * 设计权衡：
 *   - 完全本地启发式（字符串包含）可能误杀格式化数字（4231 vs 4,231）—— 所以加一道
 *     LLM 二审。
 *   - 仅在最近一次 tool_result 体量 > 400 chars 才跑：闲聊 / 纯 LLM 创作 turn 不浪费 token
 *   - score < 0.6 才报警；高一点门槛会漏报，低一点门槛会误报。0.6 是我们 dogfood
 *     的甜区。
 */
@Injectable()
export class GroundingJudgeService {
  private readonly logger = new Logger(GroundingJudgeService.name);
  /** 累计统计：埋点 + 调试看 grounding 工作情况 */
  private stats = { checks: 0, lowGroundingDetected: 0, retriedDueToLowGrounding: 0, judgeFailed: 0 };

  constructor(@Optional() private readonly structured?: StructuredOutputService) {}

  /** 全局开关 —— 默认 OFF；上线后通过 REFLEXION_ON_FACTS=true 打开 */
  isEnabled(): boolean {
    return process.env.REFLEXION_ON_FACTS === 'true';
  }

  /**
   * 触发条件：1) 功能开关开；2) tool_result 累计 > 400 chars；
   *           3) assistant text 里出现了至少一个 ≥2 位数字 或 ASIN-like token
   */
  shouldJudge(assistantText: string, toolResultsText: string): boolean {
    if (!this.isEnabled()) return false;
    if (!toolResultsText || toolResultsText.length <= 400) return false;
    if (!assistantText) return false;
    return extractSuspectTokens(assistantText).length > 0;
  }

  /**
   * 实际跑 grounding check。
   *
   * 第一步：本地 substring 检查 —— 对每个数字 / ASIN token 看看 tool_result 字符串里
   * 是不是出现过（normalize 后 / 含逗号 / 含 $ / 含千分位都视为同一个）。
   * 高命中率（≥0.6）直接 pass，省 LLM 调用。
   *
   * 第二步：低命中率时调 Haiku judge，给出 score + 缺失证据。
   */
  async judge(input: {
    assistantText: string;
    toolResultsText: string;
    userMessage: string;
  }): Promise<{ pass: boolean; score: number; unsupported: string[]; usedLlm: boolean }> {
    this.stats.checks++;

    const tokens = extractSuspectTokens(input.assistantText);
    if (tokens.length === 0) {
      return { pass: true, score: 1, unsupported: [], usedLlm: false };
    }

    const haystack = normalizeForMatch(input.toolResultsText);
    const unsupportedLocal: string[] = [];
    for (const tok of tokens) {
      const variants = expandNumericVariants(tok);
      const found = variants.some((v) => haystack.includes(v));
      if (!found) unsupportedLocal.push(tok);
    }
    const localScore = 1 - unsupportedLocal.length / tokens.length;

    // 高命中率 → pass，省 LLM 调用
    if (localScore >= 0.6) {
      return { pass: true, score: localScore, unsupported: unsupportedLocal, usedLlm: false };
    }

    // 低命中率 → 用 LLM judge 最终决定（避免数字格式差异误杀）
    if (!this.structured) {
      // 没注入 structured（dev / mock 环境）→ 直接相信本地启发式
      this.stats.lowGroundingDetected++;
      return { pass: false, score: localScore, unsupported: unsupportedLocal.slice(0, 8), usedLlm: false };
    }

    const Schema = z.object({
      score: z.number().min(0).max(1),
      unsupported: z.array(z.string()).max(10),
      reasoning: z.string().max(280),
    });

    const judgePrompt = `You verify whether every concrete number, ASIN, and price in the assistant's reply
appears in the prior tool_result data.

Output a single JSON object via the structured tool:
- score: 0..1 — fraction of suspicious tokens that ARE grounded in tool_result
- unsupported: list of up to 10 specific numbers / ASINs you could NOT find in tool_result
- reasoning: one sentence English

Rules:
- A "suspicious token" is any number with 2+ digits OR a string matching B0[A-Z0-9]{8}.
- Treat "4231" and "4,231" and "$4231" as the same token (normalize before matching).
- Markdown formatting, percent signs, and currency don't count as mismatches.
- If the tool_result truly contains the number (even reformatted), it IS grounded.
- If the assistant says generic stuff like "around 30%" without numbers in tool_result → count as unsupported.
`;

    const userBlock = `<assistant_reply>\n${input.assistantText.slice(0, 6000)}\n</assistant_reply>\n\n` +
      `<tool_result_haystack>\n${input.toolResultsText.slice(0, 12000)}\n</tool_result_haystack>\n\n` +
      `<suspect_tokens>${tokens.join(', ')}</suspect_tokens>`;

    try {
      const r = await this.structured.completeZod({
        system: judgePrompt,
        user: userBlock,
        model: 'haiku',
        reasonTag: 'grounding_judge',
        schema: Schema,
      });
      if (!r.ok) {
        this.stats.judgeFailed++;
        this.logger.warn(`grounding judge structured failed: ${r.error} — falling back to local score`);
        // Fail-conservative: 既然本地已经低于 0.6 才走到这里，LLM 失败时仍然报警
        if (localScore < 0.6) this.stats.lowGroundingDetected++;
        return {
          pass: localScore >= 0.6,
          score: localScore,
          unsupported: unsupportedLocal.slice(0, 8),
          usedLlm: false,
        };
      }
      const pass = r.data.score >= 0.6;
      if (!pass) this.stats.lowGroundingDetected++;
      return {
        pass,
        score: r.data.score,
        unsupported: r.data.unsupported.slice(0, 8),
        usedLlm: true,
      };
    } catch (e: any) {
      this.stats.judgeFailed++;
      this.logger.warn(`grounding judge threw: ${e?.message ?? e} — fail-conservative`);
      if (localScore < 0.6) this.stats.lowGroundingDetected++;
      return {
        pass: localScore >= 0.6,
        score: localScore,
        unsupported: unsupportedLocal.slice(0, 8),
        usedLlm: false,
      };
    }
  }

  /** Runtime 决定要 retry 时 bump 一下计数器 —— 仅记账用 */
  markRetried(): void {
    this.stats.retriedDueToLowGrounding++;
  }

  /** 给主 LLM 的"自我修正"提示 —— 强制下一轮只能引用 tool_result 里出现的数字 */
  static composeRetryPrompt(unsupported: string[]): string {
    const list = unsupported.slice(0, 5).map((t) => `- ${t}`).join('\n');
    return [
      '[内部修订指令 · 不要展示给用户]',
      '上一回复包含了未在工具结果里出现的具体数字 / ASIN：',
      list || '（具体 token 未列出）',
      '',
      '请直接输出修正后的【最终答案本身】，并严格遵守：',
      '1. 只能引用 tool_result 里 verbatim 出现过的数字 / ASIN / 价格 / 评分 / BSR / 搜索量。',
      '2. 工具没返回的，就说 "我目前没有这个数据"，绝不要编造。',
      '3. 第一句话就是答案内容；禁止"你说得对/我需要重做/让我重新整理"之类自述或致歉，不要解释你改了什么。',
    ].join('\n');
  }

  getStats() {
    return { ...this.stats };
  }
}

// ──────────────── helpers (file-scoped, pure functions) ────────────────

/**
 * 抽出 assistant 回复里 "需要核对" 的 token：
 *   - ≥2 位连续数字（含可能的逗号 / 小数点 / 美元符号）
 *   - ASIN-like: B0[A-Z0-9]{8}
 * 去重 + 截断保护（防 prompt 注入超长）
 */
function extractSuspectTokens(text: string): string[] {
  const tokens = new Set<string>();

  // ASIN
  const asinRe = /B0[A-Z0-9]{8}/g;
  let m: RegExpExecArray | null;
  while ((m = asinRe.exec(text)) !== null) tokens.add(m[0]);

  // 数字（允许千分位逗号 / 小数点 / 前缀 $ / 后缀 %）
  const numRe = /\$?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?|\$?\d{2,}(?:\.\d+)?%?/g;
  while ((m = numRe.exec(text)) !== null) {
    const tok = m[0];
    // 跳过明显非业务的小数字 / 年份等？保守起见全部纳入，让 judge 决定
    tokens.add(tok);
  }

  // 限制最多 40 个 token，避免 prompt 过长
  return Array.from(tokens).slice(0, 40);
}

/** tool_result haystack normalization —— 去掉 \n / 多余空格，便于 substring 匹配 */
function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/**
 * 对一个 token 生成可能的变体形式（'4,231' / '4231' / '$4231' / '4231.00'）
 * 用于 substring 匹配前的 normalization。
 */
function expandNumericVariants(tok: string): string[] {
  const variants = new Set<string>([tok]);
  const cleaned = tok.replace(/[$,%]/g, '');
  variants.add(cleaned);

  // 数字 token：去千分位 + 加千分位都试一遍
  if (/^\$?[\d,]+(\.\d+)?%?$/.test(tok)) {
    const noCommas = cleaned;
    variants.add(noCommas);
    const num = parseFloat(noCommas);
    if (!Number.isNaN(num)) {
      variants.add(String(num));
      variants.add(num.toLocaleString('en-US'));
      // 整数部分
      variants.add(String(Math.trunc(num)));
    }
  }
  return Array.from(variants);
}
