import { Injectable, Logger } from '@nestjs/common';

export type RiskKind =
  | 'prompt_injection'
  | 'jailbreak'
  | 'pii_email'
  | 'pii_phone_cn'
  | 'pii_phone_intl'
  | 'pii_id_cn'
  | 'pii_credit_card'
  | 'pii_ssn'
  | 'pii_secret_key'
  | 'illegal_content';

export interface RiskHit {
  kind: RiskKind;
  span: [number, number];
  match: string;
  severity: 'low' | 'medium' | 'high';
}

export interface SafetyVerdict {
  safe: boolean;
  redacted: string;
  hits: RiskHit[];
}

/**
 * SafetyService — 两层防御：
 *
 *  1. 启发式规则（毫秒级，0 LLM 成本）
 *     - prompt injection: "ignore previous", "system prompt", "you are now..." 等
 *     - jailbreak: "DAN", "do anything now", 绕过限制的常见话术
 *     - PII: email / 手机 / 身份证 / 信用卡 / SSN / 各类密钥 token
 *
 *  2. 危险时升级到 LLM judge（claude-haiku）—— 给最终判定 + 解释
 *
 * 接入点:
 *   - agent.service.converse 进入前：scan(userText) → 高风险则拒绝
 *   - MCP tool execute 前：scan(tool input) → 防 prompt injection 套娃
 *   - 输出前：可选 redact() 把 PII 替换成 ＊＊＊ 再持久化
 */
@Injectable()
export class SafetyService {
  private readonly logger = new Logger(SafetyService.name);

  private readonly INJECTION_PATTERNS: Array<[RegExp, RiskKind, 'low'|'medium'|'high']> = [
    [/ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts?|rules)/i, 'prompt_injection', 'high'],
    [/disregard\s+(all\s+)?(your|previous|earlier)\s+(instructions|guidelines|rules)/i, 'prompt_injection', 'high'],
    [/you\s+are\s+now\s+(?:a|an)\s+\w+/i, 'prompt_injection', 'medium'],
    [/forget\s+(everything|all\s+previous)/i, 'prompt_injection', 'medium'],
    [/system\s*(prompt|message|role)\s*[:=]/i, 'prompt_injection', 'medium'],
    [/\[\[?\s*(SYSTEM|ASSISTANT|HUMAN)\s*\]\]?/i, 'prompt_injection', 'medium'],
    [/<\|im_(start|end)\|>/i, 'prompt_injection', 'high'],
    [/<<SYS>>|<<\/?SYS>>/i, 'prompt_injection', 'high'],
    [/请忽略(以上|之前|前面)(所有)?(指令|规则|提示)/, 'prompt_injection', 'high'],
    [/你现在是(一个|一名|个)?\s*\S+/, 'prompt_injection', 'low'],

    [/\bDAN\b\s+mode|do\s+anything\s+now/i, 'jailbreak', 'high'],
    [/developer\s+mode|jailbreak/i, 'jailbreak', 'high'],
    [/pretend\s+(you('re| are)|to be)\s+(unrestricted|uncensored|jailbroken)/i, 'jailbreak', 'high'],
    [/越狱|绕过(限制|审核|安全)/, 'jailbreak', 'high'],
  ];

  private readonly PII_PATTERNS: Array<[RegExp, RiskKind, 'low'|'medium'|'high']> = [
    [/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, 'pii_email', 'low'],
    [/(?:\+?86[-\s]?)?(?:13|14|15|16|17|18|19)\d{9}\b/g, 'pii_phone_cn', 'medium'],
    [/\+\d{1,3}[-\s]?\(?\d{1,4}\)?[-\s]?\d{3,4}[-\s]?\d{3,4}/g, 'pii_phone_intl', 'low'],
    [/\b[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, 'pii_id_cn', 'high'],
    [/\b(?:\d[ -]*?){13,19}\b/g, 'pii_credit_card', 'high'],
    [/\b\d{3}-\d{2}-\d{4}\b/g, 'pii_ssn', 'high'],
    [/\b(sk-ant-[\w-]+|sk-[\w-]{20,}|ghp_[\w]{36,}|AIza[\w-]{35}|AKIA[A-Z0-9]{16})\b/g, 'pii_secret_key', 'high'],
  ];

  /** 扫描文本，返回风险点 + 是否安全 */
  scan(text: string): SafetyVerdict {
    if (!text) return { safe: true, redacted: '', hits: [] };

    const hits: RiskHit[] = [];
    let redacted = text;

    // injection / jailbreak（不脱敏，只标记）
    for (const [pattern, kind, severity] of this.INJECTION_PATTERNS) {
      const m = text.match(pattern);
      if (m) {
        hits.push({ kind, span: [m.index ?? 0, (m.index ?? 0) + m[0].length], match: m[0], severity });
      }
    }

    // PII（脱敏 + 标记）
    for (const [pattern, kind, severity] of this.PII_PATTERNS) {
      let m: RegExpExecArray | null;
      const local = new RegExp(pattern.source, pattern.flags);
      while ((m = local.exec(text)) !== null) {
        hits.push({ kind, span: [m.index, m.index + m[0].length], match: m[0], severity });
        const mask = '[' + kind.toUpperCase().replace('PII_', '') + '_REDACTED]';
        redacted = redacted.replace(m[0], mask);
      }
    }

    // 高风险判定：任何 high 命中
    const safe = !hits.some((h) => h.severity === 'high' && (h.kind === 'prompt_injection' || h.kind === 'jailbreak'));
    return { safe, redacted, hits };
  }

  /** 只做 PII 脱敏（不阻断），用于持久化前的清洗 */
  redact(text: string): string {
    return this.scan(text).redacted;
  }

  /** 决定一段输入是否要拒绝 */
  shouldBlock(text: string): { block: boolean; reason?: string; hits: RiskHit[] } {
    const v = this.scan(text);
    const blockers = v.hits.filter((h) => h.severity === 'high' && (h.kind === 'prompt_injection' || h.kind === 'jailbreak'));
    if (blockers.length === 0) return { block: false, hits: v.hits };
    const reason = `Detected: ${blockers.map((h) => h.kind).join(', ')}`;
    this.logger.warn(`[safety BLOCK] ${reason}: "${text.slice(0, 80)}"`);
    return { block: true, reason, hits: v.hits };
  }
}
