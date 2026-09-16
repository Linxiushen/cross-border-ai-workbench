import { Guard, GuardContext, GuardResult, GuardViolation, fail, pass } from './types';

/**
 * GroundingGuard —— 幻觉检测（输出是否有上下文支撑）
 *
 * 仅在提供了 groundingSources（RAG chunk / 检索内容）时生效。思路：
 *   - 把输出切成句子，挑"看起来在陈述事实"的句子（含数字 / 大写专名 / 具体声明）
 *   - 对每个事实句，算它的实词与全部 source 实词的重叠率
 *   - 重叠率低于阈值的句子标记为"未被支撑"——潜在幻觉
 *
 * 这是轻量启发式（非 NLI 模型），目的是 catch 明显编造（输出引入了 source 里完全没有的数字/专名）。
 * 真生产可把可疑句升级到 LLM-as-judge 做 entailment 判定。
 */
const SUPPORT_THRESHOLD = 0.5;

export class GroundingGuard implements Guard {
  readonly name = 'grounding';
  readonly defaultSeverity = 'medium' as const;

  check(text: string, ctx: GuardContext): GuardResult {
    const sources = (ctx.groundingSources ?? []).filter(Boolean);
    if (!text || sources.length === 0) return pass(this.name, this.defaultSeverity);

    const sourceTokens = new Set(tokenize(sources.join(' ')));
    if (sourceTokens.size === 0) return pass(this.name, this.defaultSeverity);

    const sentences = splitSentences(text);
    const violations: GuardViolation[] = [];

    for (const sent of sentences) {
      if (!looksFactual(sent)) continue;
      const toks = tokenize(sent).filter((t) => t.length > 1);
      if (toks.length < 3) continue;
      const supported = toks.filter((t) => sourceTokens.has(t)).length;
      const ratio = supported / toks.length;
      if (ratio < SUPPORT_THRESHOLD) {
        violations.push({
          code: 'grounding.unsupported',
          message: `claim not supported by sources (support=${ratio.toFixed(2)})`,
          snippet: sent.slice(0, 80),
        });
      }
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations);
  }
}

/** 含数字 / 连续大写专名 / 比较级 → 像在陈述可验证事实 */
function looksFactual(s: string): boolean {
  return /\d/.test(s) || /[A-Z][a-z]+\s+[A-Z][a-z]+/.test(s) || /\b(is|are|was|were|has|have)\b/i.test(s);
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}
