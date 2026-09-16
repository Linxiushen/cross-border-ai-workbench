/**
 * Guardrails —— LLM 输出侧的可组合校验层
 *
 * 区别于 SafetyService（输入侧：拦截 prompt injection / jailbreak / 入库脱敏），
 * Guardrails 跑在 **模型生成之后、返回用户之前**，校验输出是否违反业务/合规/格式契约。
 *
 * 设计要点:
 *   - 每个 Guard 是纯函数式检查器：check(text, ctx) → GuardResult，无副作用、可单测。
 *   - Guard 可选地提供 fixedText（自动修复版，如脱敏后的文本）。
 *   - Pipeline 按 policy 给每个 guard 指定 action（off/warn/redact/block），聚合成最终裁决。
 *
 * 这是生产 LLM 应用的标配"输出护栏"——把"模型可能说错话"的风险收敛到可审计的策略层。
 */

export type GuardSeverity = 'info' | 'low' | 'medium' | 'high';

/** policy 对单个 guard 命中后的处理动作 */
export type GuardAction = 'off' | 'warn' | 'redact' | 'block';

export interface GuardViolation {
  /** 机器可读的违规码，如 'pii.email' / 'compliance.absolute_claim' */
  code: string;
  message: string;
  /** 命中片段在文本中的位置（可选） */
  span?: [number, number];
  snippet?: string;
}

export interface GuardResult {
  guard: string;
  passed: boolean;
  severity: GuardSeverity;
  violations: GuardViolation[];
  /** 若 guard 能自动修复（如脱敏），给出修复后的文本 */
  fixedText?: string;
}

export interface GuardContext {
  /** 该输出对应的用户输入（grounding / 相关性判定用） */
  userInput?: string;
  /** 提供给模型的上下文（RAG chunk / 记忆）—— grounding guard 用它判断有没有编造 */
  groundingSources?: string[];
  /** 业务侧自定义词表 */
  bannedPhrases?: string[];
  competitorNames?: string[];
  /** 期望输出格式约束 */
  format?: {
    type?: 'json' | 'text';
    maxChars?: number;
    minChars?: number;
    mustMatch?: string; // 正则
  };
  locale?: 'zh' | 'en';
}

export interface Guard {
  readonly name: string;
  /** 默认严重度（policy 未覆盖时用） */
  readonly defaultSeverity: GuardSeverity;
  check(text: string, ctx: GuardContext): GuardResult;
}

/** 工具：构造一个通过的结果 */
export function pass(guard: string, severity: GuardSeverity = 'info'): GuardResult {
  return { guard, passed: true, severity, violations: [] };
}

/** 工具：构造一个失败的结果 */
export function fail(
  guard: string,
  severity: GuardSeverity,
  violations: GuardViolation[],
  fixedText?: string,
): GuardResult {
  return { guard, passed: violations.length === 0, severity, violations, fixedText };
}
