import { Injectable, Logger } from '@nestjs/common';
import { Guard, GuardAction, GuardContext, GuardResult, GuardSeverity } from './guards/types';
import { PiiLeakGuard } from './guards/pii-leak.guard';
import { BannedPhraseGuard, CompetitorMentionGuard } from './guards/banned-phrase.guard';
import { ComplianceClaimGuard } from './guards/compliance-claim.guard';
import { GroundingGuard } from './guards/grounding.guard';
import { FormatGuard, ToxicityGuard, RepetitionGuard } from './guards/format-toxicity-repetition.guard';

/**
 * 一条 guardrail policy = 每个 guard 配一个 action。未列出的 guard 默认 'off'。
 */
export type GuardrailPolicy = Record<string, GuardAction>;

export interface GuardrailRunResult {
  /** 最终裁决：allow=原样 / redact=已脱敏 / block=拦截 */
  action: 'allow' | 'redact' | 'block';
  /** 处理后的输出（block 时为 refusal 占位） */
  output: string;
  /** 是否相对原文有改动 */
  modified: boolean;
  /** block 原因（命中了 block-action 的 guard） */
  blockedBy: string[];
  results: GuardResult[];
  /** 扁平化的全部违规（便于落库 / 前端展示） */
  violations: { guard: string; code: string; message: string; action: GuardAction; severity: GuardSeverity }[];
}

const SEVERITY_RANK: Record<GuardSeverity, number> = { info: 0, low: 1, medium: 2, high: 3 };

/** 平台默认 policy —— 合规/PII/毒性强拦，其余告警 */
export const DEFAULT_POLICY: GuardrailPolicy = {
  pii_leak: 'redact',
  toxicity: 'block',
  compliance_claim: 'block',
  banned_phrase: 'redact',
  competitor_mention: 'warn',
  grounding: 'warn',
  format: 'warn',
  repetition: 'warn',
};

@Injectable()
export class GuardrailPipelineService {
  private readonly logger = new Logger(GuardrailPipelineService.name);
  private readonly registry = new Map<string, Guard>();

  constructor() {
    for (const g of [
      new PiiLeakGuard(),
      new BannedPhraseGuard(),
      new CompetitorMentionGuard(),
      new ComplianceClaimGuard(),
      new GroundingGuard(),
      new FormatGuard(),
      new ToxicityGuard(),
      new RepetitionGuard(),
    ]) {
      this.registry.set(g.name, g);
    }
  }

  /** 列出所有可用 guard（前端配 policy 用） */
  listGuards() {
    return [...this.registry.values()].map((g) => ({ name: g.name, defaultSeverity: g.defaultSeverity }));
  }

  /**
   * 跑 pipeline。
   *
   * 流程:
   *   1. 对每个 action != off 的 guard，在*原文*上 check（拿到完整 violations 报告）
   *   2. block-action 且有违规 → 记入 blockedBy
   *   3. 若有 block → action=block，output 替换为 refusal（不泄漏原始可疑内容）
   *   4. 否则把所有 redact-action 的 guard 串行作用在文本上（re-run 保证链式脱敏正确）
   */
  run(text: string, policy: GuardrailPolicy, ctx: GuardContext = {}): GuardrailRunResult {
    const active = Object.entries(policy).filter(([, a]) => a && a !== 'off');
    const results: GuardResult[] = [];
    const violations: GuardrailRunResult['violations'] = [];
    const blockedBy: string[] = [];

    for (const [name, action] of active) {
      const guard = this.registry.get(name);
      if (!guard) continue;
      const r = guard.check(text, ctx);
      results.push(r);
      if (!r.passed) {
        for (const v of r.violations) {
          violations.push({ guard: name, code: v.code, message: v.message, action, severity: r.severity });
        }
        if (action === 'block') blockedBy.push(name);
      }
    }

    if (blockedBy.length > 0) {
      return {
        action: 'block',
        output: this.refusalMessage(ctx.locale),
        modified: true,
        blockedBy,
        results,
        violations,
      };
    }

    // 串行脱敏
    let output = text;
    let modified = false;
    for (const [name, action] of active) {
      if (action !== 'redact') continue;
      const guard = this.registry.get(name)!;
      const r = guard.check(output, ctx);
      if (!r.passed && r.fixedText && r.fixedText !== output) {
        output = r.fixedText;
        modified = true;
      }
    }

    return {
      action: modified ? 'redact' : 'allow',
      output,
      modified,
      blockedBy: [],
      results,
      violations,
    };
  }

  /** 给一次运行打一个总体风险分（0..1，越高越危险） */
  riskScore(result: GuardrailRunResult): number {
    if (result.action === 'block') return 1;
    if (result.violations.length === 0) return 0;
    const maxSev = Math.max(...result.violations.map((v) => SEVERITY_RANK[v.severity]));
    const count = result.violations.length;
    // 严重度主导 + 数量微调
    return Math.min(1, (maxSev / 3) * 0.8 + Math.min(count, 5) / 5 * 0.2);
  }

  private refusalMessage(locale?: 'zh' | 'en'): string {
    return locale === 'en'
      ? '[Response withheld: it violated content/compliance guardrails. Please rephrase your request.]'
      : '[已拦截：该回复触发了内容/合规护栏。请调整你的请求后重试。]';
  }
}
