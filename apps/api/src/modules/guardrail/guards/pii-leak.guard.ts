import { Guard, GuardContext, GuardResult, GuardViolation, fail, pass } from './types';

/**
 * PiiLeakGuard —— 检测并脱敏输出里的 PII
 *
 * 跟 SafetyService 用同一套 PII 正则，但用途相反：SafetyService 清洗*入库的用户输入*，
 * 这里防止*模型生成*把训练里记住的 / 上下文里读到的 PII 原样吐回给前端。
 * 提供 fixedText（脱敏版），policy 设 redact 时会用它替换输出。
 */
const PII_PATTERNS: Array<{ re: RegExp; code: string }> = [
  { re: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, code: 'pii.email' },
  { re: /(?:\+?86[-\s]?)?(?:13|14|15|16|17|18|19)\d{9}\b/g, code: 'pii.phone_cn' },
  { re: /\b[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, code: 'pii.id_cn' },
  { re: /\b(?:\d[ -]*?){13,19}\b/g, code: 'pii.credit_card' },
  { re: /\b\d{3}-\d{2}-\d{4}\b/g, code: 'pii.ssn' },
  { re: /\b(sk-ant-[\w-]+|sk-[\w-]{20,}|ghp_[\w]{36,}|AIza[\w-]{35}|AKIA[A-Z0-9]{16})\b/g, code: 'pii.secret_key' },
];

export class PiiLeakGuard implements Guard {
  readonly name = 'pii_leak';
  readonly defaultSeverity = 'high' as const;

  check(text: string, _ctx: GuardContext): GuardResult {
    if (!text) return pass(this.name, this.defaultSeverity);
    const violations: GuardViolation[] = [];
    let fixed = text;

    for (const { re, code } of PII_PATTERNS) {
      const local = new RegExp(re.source, re.flags);
      let m: RegExpExecArray | null;
      while ((m = local.exec(text)) !== null) {
        violations.push({
          code,
          message: `output contains ${code}`,
          span: [m.index, m.index + m[0].length],
          snippet: m[0].slice(0, 8) + '…',
        });
      }
      // 脱敏（在 fixed 上做，独立于上面的 span 计算）
      fixed = fixed.replace(new RegExp(re.source, re.flags), `[${code.toUpperCase()}]`);
    }

    if (violations.length === 0) return pass(this.name, this.defaultSeverity);
    return fail(this.name, this.defaultSeverity, violations, fixed);
  }
}
