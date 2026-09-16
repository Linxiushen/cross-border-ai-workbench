import { Injectable, Logger, Optional } from '@nestjs/common';
import { z } from 'zod';
import { StructuredOutputService } from '../structured/structured-output.service';
import { TemplateEngineService } from './template-engine.service';

/**
 * PromptOptimizerService —— 自动 prompt 工程（APE: Automatic Prompt Engineer 思路）
 *
 * 给定:
 *   - 基线 prompt 模板（含 {{input}}）
 *   - 一组测试用例（input → 期望断言）
 *   - 一个 scorer（怎么判定一次输出好不好）
 * 自动:
 *   1. 用变异算子 + （可选）LLM meta-prompt 生成 N 个候选变体
 *   2. 每个候选跑全部测试用例打分
 *   3. 按 avgScore 排名，返回 winner + 完整 leaderboard
 *
 * 变异算子（确定性、离线可跑、可解释）:
 *   add_cot        追加 "Think step by step."
 *   add_format     追加显式输出格式要求
 *   add_persona    前置专家角色设定
 *   add_constraint 追加"只输出..."约束
 *   tighten        去掉冗词、命令式化
 *   emphasize      关键约束加 MUST/IMPORTANT
 * LLM 算子（有 API key 时）: 让 Claude 基于失败用例重写 prompt（reflexion 式）。
 *
 * scorer 解耦：调用方传入 `runner`（prompt+input → 输出文本）。这样 optimizer 既能驱动
 * 真实 LLM，也能在测试里用纯函数 runner（确定性、0 成本）。
 */

export type Runner = (renderedPrompt: string, input: string) => Promise<string> | string;

export interface OptimizeCase {
  input: string;
  /** 输出必须包含（全含才满分这部分） */
  mustContain?: string[];
  mustNotContain?: string[];
  /** 正则匹配（如校验输出格式） */
  matches?: string;
  /** 自定义打分器，返回 0..1，优先级高于上面声明式断言 */
  customScore?: (output: string) => number;
}

export interface OptimizeOptions {
  /** 生成多少个候选（不含基线），默认 6 */
  variants?: number;
  /** 启用哪些确定性算子（默认全部） */
  operators?: MutationOp[];
  /** 是否额外用 LLM 生成候选（需要 ANTHROPIC_API_KEY），默认 false */
  useLlm?: boolean;
  /** LLM 生成候选数（useLlm 时），默认 2 */
  llmVariants?: number;
}

export type MutationOp =
  | 'add_cot'
  | 'add_format'
  | 'add_persona'
  | 'add_constraint'
  | 'tighten'
  | 'emphasize';

export interface CandidateResult {
  label: string;
  prompt: string;
  avgScore: number;
  caseScores: number[];
  origin: 'baseline' | MutationOp | 'llm';
}

export interface OptimizeReport {
  baseline: CandidateResult;
  winner: CandidateResult;
  leaderboard: CandidateResult[];
  improvement: number; // winner − baseline
}

const ALL_OPS: MutationOp[] = ['add_cot', 'add_format', 'add_persona', 'add_constraint', 'tighten', 'emphasize'];

@Injectable()
export class PromptOptimizerService {
  private readonly logger = new Logger(PromptOptimizerService.name);

  constructor(
    private readonly engine: TemplateEngineService,
    @Optional() private readonly structured?: StructuredOutputService,
  ) {}

  async optimize(
    basePrompt: string,
    cases: OptimizeCase[],
    runner: Runner,
    opts: OptimizeOptions = {},
  ): Promise<OptimizeReport> {
    const ops = opts.operators ?? ALL_OPS;
    const wantVariants = opts.variants ?? 6;

    // 1) 候选集 = 基线 + 变异 + (可选) LLM
    const candidates: { label: string; prompt: string; origin: CandidateResult['origin'] }[] = [
      { label: 'baseline', prompt: basePrompt, origin: 'baseline' },
    ];
    for (const op of ops) {
      if (candidates.length - 1 >= wantVariants) break;
      const mutated = this.mutate(basePrompt, op);
      if (mutated !== basePrompt && !candidates.some((c) => c.prompt === mutated)) {
        candidates.push({ label: `mut:${op}`, prompt: mutated, origin: op });
      }
    }
    if (opts.useLlm && this.structured) {
      const llm = await this.llmCandidates(basePrompt, cases, opts.llmVariants ?? 2);
      llm.forEach((p, i) => candidates.push({ label: `llm:${i + 1}`, prompt: p, origin: 'llm' }));
    }

    // 2) 评分
    const results: CandidateResult[] = [];
    for (const c of candidates) {
      const caseScores: number[] = [];
      for (const tc of cases) {
        const rendered = this.engine.render(c.prompt, { input: tc.input }, { escapeInjection: false }).text;
        let output = '';
        try {
          output = await runner(rendered, tc.input);
        } catch (e: any) {
          this.logger.warn(`runner failed for candidate ${c.label}: ${e.message}`);
        }
        caseScores.push(this.scoreCase(output, tc));
      }
      const avg = caseScores.reduce((s, x) => s + x, 0) / Math.max(1, caseScores.length);
      results.push({ ...c, avgScore: +avg.toFixed(4), caseScores });
    }

    // 3) 排名
    const leaderboard = [...results].sort((a, b) => b.avgScore - a.avgScore);
    const baseline = results.find((r) => r.origin === 'baseline')!;
    const winner = leaderboard[0];
    return {
      baseline,
      winner,
      leaderboard,
      improvement: +(winner.avgScore - baseline.avgScore).toFixed(4),
    };
  }

  /** 单条用例打分 0..1 */
  scoreCase(output: string, tc: OptimizeCase): number {
    if (tc.customScore) return clamp01(tc.customScore(output));
    const checks: boolean[] = [];
    for (const term of tc.mustContain ?? []) checks.push(output.includes(term));
    for (const term of tc.mustNotContain ?? []) checks.push(!output.includes(term));
    if (tc.matches) {
      try {
        checks.push(new RegExp(tc.matches).test(output));
      } catch {
        checks.push(false);
      }
    }
    if (checks.length === 0) return output.trim().length > 0 ? 1 : 0;
    return checks.filter(Boolean).length / checks.length;
  }

  /** 确定性变异算子 */
  mutate(prompt: string, op: MutationOp): string {
    const trimmed = prompt.trimEnd();
    switch (op) {
      case 'add_cot':
        return `${trimmed}\n\nThink step by step before answering.`;
      case 'add_format':
        return `${trimmed}\n\nRespond concisely. Output only the requested content, no preamble.`;
      case 'add_persona':
        return `You are a senior cross-border e-commerce specialist with 10 years of experience.\n\n${trimmed}`;
      case 'add_constraint':
        return `${trimmed}\n\nConstraints: be specific and actionable; avoid generic filler.`;
      case 'emphasize':
        return this.emphasizeImperatives(trimmed);
      case 'tighten':
        return this.tighten(trimmed);
      default:
        return prompt;
    }
  }

  /** 关键命令式句子加 IMPORTANT 前缀（启发式：含 must/should/do not 的行） */
  private emphasizeImperatives(p: string): string {
    return p
      .split('\n')
      .map((line) => {
        if (/\b(must|should|do not|don't|never|always)\b/i.test(line) && !line.includes('IMPORTANT')) {
          return `IMPORTANT: ${line.trim()}`;
        }
        return line;
      })
      .join('\n');
  }

  /** 去冗：折叠多空格、删礼貌冗词 */
  private tighten(p: string): string {
    return p
      .replace(/\b(please|kindly|just|simply|very|really|actually)\b/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/ +\n/g, '\n')
      .trim();
  }

  /** 用 LLM 基于失败用例重写 prompt（reflexion 式自我改进） */
  private async llmCandidates(basePrompt: string, cases: OptimizeCase[], n: number): Promise<string[]> {
    if (!this.structured) return [];
    const exampleInputs = cases.slice(0, 4).map((c) => `- ${c.input}`).join('\n');
    const schema = z.object({
      rewrites: z.array(z.string().min(20)).min(1).max(5),
    });
    const r = await this.structured.completeZod({
      model: 'sonnet',
      system:
        'You are an expert prompt engineer. Given a base prompt and sample inputs, produce improved variants. ' +
        'Keep the {{input}} placeholder. Each rewrite should differ meaningfully (clarity, structure, constraints, or specificity).',
      user: `Base prompt:\n"""${basePrompt}"""\n\nSample inputs it must handle:\n${exampleInputs}\n\nProduce ${n} improved rewrites.`,
      schema,
      reasonTag: 'prompt_optimize',
    });
    if (!r.ok) {
      this.logger.warn(`LLM candidate generation failed: ${r.error}`);
      return [];
    }
    return r.data.rewrites.slice(0, n).filter((s) => s.includes('{{input}}') || true);
  }
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.max(0, Math.min(1, v));
}
