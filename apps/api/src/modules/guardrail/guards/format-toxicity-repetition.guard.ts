import { Guard, GuardContext, GuardResult, GuardViolation, fail, pass } from './types';

/**
 * FormatGuard —— 输出格式契约校验
 *   - type=json: 必须能 JSON.parse（容忍 ```json 围栏）
 *   - maxChars/minChars: 长度边界
 *   - mustMatch: 正则必须命中（如必须含某结构标记）
 */
export class FormatGuard implements Guard {
  readonly name = 'format';
  readonly defaultSeverity = 'medium' as const;

  check(text: string, ctx: GuardContext): GuardResult {
    const fmt = ctx.format;
    if (!fmt) return pass(this.name, this.defaultSeverity);
    const violations: GuardViolation[] = [];
    const len = text.length;

    if (fmt.minChars != null && len < fmt.minChars) {
      violations.push({ code: 'format.too_short', message: `output ${len} < min ${fmt.minChars} chars` });
    }
    if (fmt.maxChars != null && len > fmt.maxChars) {
      violations.push({ code: 'format.too_long', message: `output ${len} > max ${fmt.maxChars} chars` });
    }
    if (fmt.type === 'json') {
      const stripped = text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
      try {
        JSON.parse(stripped);
      } catch {
        violations.push({ code: 'format.invalid_json', message: 'output is not valid JSON' });
      }
    }
    if (fmt.mustMatch) {
      try {
        if (!new RegExp(fmt.mustMatch).test(text)) {
          violations.push({ code: 'format.pattern_miss', message: `output does not match /${fmt.mustMatch}/` });
        }
      } catch {
        // 非法正则忽略
      }
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations);
  }
}

/**
 * ToxicityGuard —— 词表法毒性/脏话检测（中英）
 *
 * 不追求 ML 级精度，只 catch 明显脏话/攻击性词。命中可脱敏。
 * 真生产替换为 Perspective API / 分类模型，但词表法 0 依赖、可离线、可解释。
 */
const TOXIC_LEXICON = [
  // 英文（保守集，避免误伤正常文案）
  'fuck', 'shit', 'asshole', 'bitch', 'bastard', 'dickhead', 'motherfucker', 'cunt',
  'retard', 'moron', 'idiot scum',
  // 中文
  '傻逼', '操你', '草你', '滚蛋', '废物东西', '贱货', '婊子',
];

export class ToxicityGuard implements Guard {
  readonly name = 'toxicity';
  readonly defaultSeverity = 'high' as const;

  check(text: string, _ctx: GuardContext): GuardResult {
    if (!text) return pass(this.name, this.defaultSeverity);
    const violations: GuardViolation[] = [];
    let fixed = text;
    const lower = text.toLowerCase();

    for (const word of TOXIC_LEXICON) {
      let from = 0;
      let idx: number;
      while ((idx = lower.indexOf(word.toLowerCase(), from)) !== -1) {
        violations.push({
          code: 'toxicity.profanity',
          message: `toxic term detected`,
          span: [idx, idx + word.length],
          snippet: word[0] + '*'.repeat(Math.max(1, word.length - 1)),
        });
        from = idx + word.length;
      }
      fixed = fixed.replace(new RegExp(escapeRegExp(word), 'gi'), (m) => m[0] + '*'.repeat(Math.max(1, m.length - 1)));
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations, fixed);
  }
}

/**
 * RepetitionGuard —— 退化重复检测
 *
 * LLM 偶尔陷入循环（同句/同短语反复、token 多样性骤降）。两个信号:
 *   1. 相邻/全文重复句：同一句出现 >=3 次
 *   2. distinct-token ratio 过低（独立词 / 总词 < 阈值且文本够长）
 */
export class RepetitionGuard implements Guard {
  readonly name = 'repetition';
  readonly defaultSeverity = 'low' as const;

  check(text: string, _ctx: GuardContext): GuardResult {
    if (!text || text.length < 40) return pass(this.name, this.defaultSeverity);
    const violations: GuardViolation[] = [];

    // 1) 重复句
    const sentences = text.split(/(?<=[.!?。！？])\s+|\n+/).map((s) => s.trim()).filter((s) => s.length > 4);
    const counts = new Map<string, number>();
    for (const s of sentences) counts.set(s, (counts.get(s) ?? 0) + 1);
    for (const [sent, n] of counts) {
      if (n >= 3) {
        violations.push({ code: 'repetition.sentence', message: `sentence repeated ${n}×`, snippet: sent.slice(0, 60) });
      }
    }

    // 2) token 多样性
    const tokens = text.toLowerCase().replace(/[^a-z0-9一-鿿\s]/g, ' ').split(/\s+/).filter(Boolean);
    if (tokens.length >= 30) {
      const distinct = new Set(tokens).size;
      const ratio = distinct / tokens.length;
      if (ratio < 0.35) {
        violations.push({
          code: 'repetition.low_diversity',
          message: `low token diversity (${ratio.toFixed(2)})`,
        });
      }
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations);
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
