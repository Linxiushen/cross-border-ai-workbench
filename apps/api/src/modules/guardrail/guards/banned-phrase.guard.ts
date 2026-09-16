import { Guard, GuardContext, GuardResult, GuardViolation, fail, pass } from './types';

/**
 * BannedPhraseGuard —— 业务自定义禁用词
 *
 * 用 ctx.bannedPhrases（来自 policy）做大小写不敏感的子串/词边界匹配。
 * 命中可脱敏成 ▇。典型用途：禁止模型提及某些内部代号、停售品类、敏感词。
 */
export class BannedPhraseGuard implements Guard {
  readonly name = 'banned_phrase';
  readonly defaultSeverity = 'medium' as const;

  check(text: string, ctx: GuardContext): GuardResult {
    const banned = (ctx.bannedPhrases ?? []).filter(Boolean);
    if (!text || banned.length === 0) return pass(this.name, this.defaultSeverity);

    const violations: GuardViolation[] = [];
    let fixed = text;
    const lower = text.toLowerCase();

    for (const phrase of banned) {
      const needle = phrase.toLowerCase();
      let from = 0;
      let idx: number;
      while ((idx = lower.indexOf(needle, from)) !== -1) {
        violations.push({
          code: 'banned.phrase',
          message: `banned phrase: "${phrase}"`,
          span: [idx, idx + phrase.length],
          snippet: phrase,
        });
        from = idx + needle.length;
      }
      // 脱敏：保留首字符 + ▇
      fixed = fixed.replace(
        new RegExp(escapeRegExp(phrase), 'gi'),
        (m) => m[0] + '▇'.repeat(Math.max(1, m.length - 1)),
      );
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations, fixed);
  }
}

/**
 * CompetitorMentionGuard —— 防止文案里点名竞品
 *
 * 跨境电商 listing/广告里提竞品名既不专业也可能侵权。用 ctx.competitorNames 词边界匹配。
 */
export class CompetitorMentionGuard implements Guard {
  readonly name = 'competitor_mention';
  readonly defaultSeverity = 'low' as const;

  check(text: string, ctx: GuardContext): GuardResult {
    const names = (ctx.competitorNames ?? []).filter(Boolean);
    if (!text || names.length === 0) return pass(this.name, this.defaultSeverity);

    const violations: GuardViolation[] = [];
    for (const name of names) {
      const re = new RegExp(`\\b${escapeRegExp(name)}\\b`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        violations.push({
          code: 'competitor.mention',
          message: `mentions competitor: "${name}"`,
          span: [m.index, m.index + m[0].length],
          snippet: m[0],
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
