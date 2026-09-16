import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { StructuredOutputService } from '../../modules/structured/structured-output.service';

/**
 * Agentic 推理工具集 —— 把"显式推理"做成可调用的工具。
 *   - deep_reason：结构化思维链(CoT)——把难题拆成子问题、逐步推理、列假设、给结论 + 置信度 + 待解问题。
 *   - self_consistency_check：自洽性投票——对同一问题独立采样 N 次, 聚合(数值取中位/类别取多数)并报一致度。
 * 二者都是真实的 LLM 推理(provenance=estimated/mixed)：暴露推理过程, 不编造事实数字。
 */

function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }

// ── 1) deep_reason —— 结构化思维链 ────────────────────────────────────────
const DEEP_REASON_SYSTEM =
  '你是一个严谨的推理引擎。对用户给的问题, 做**显式的结构化推理**(不要只给结论)：' +
  '① 复述/澄清问题(restated)；② 拆成关键子问题(subProblems)；③ 逐个维度推理(steps, 每步 aspect+reasoning)；' +
  '④ 列出你依赖的假设(assumptions)；⑤ 给出结论(conclusion)与 0-1 置信度(confidence)；⑥ 列出仍待确认的问题(openQuestions)。' +
  '诚实：区分"已知事实 vs 推断 vs 假设"；不编造具体数字/来源, 需要外部数据就在 assumptions/openQuestions 里点明。用中文。';

const DEEP_REASON_SCHEMA = {
  type: 'object',
  properties: {
    restated: { type: 'string', description: '复述/澄清后的问题' },
    subProblems: { type: 'array', items: { type: 'string' }, description: '拆出的关键子问题' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: { aspect: { type: 'string', description: '推理的维度/角度' }, reasoning: { type: 'string', description: '该维度的推理' } },
        required: ['aspect', 'reasoning'],
      },
      description: '逐步推理链',
    },
    assumptions: { type: 'array', items: { type: 'string' }, description: '依赖的假设' },
    conclusion: { type: 'string', description: '结论' },
    confidence: { type: 'number', description: '0-1 置信度' },
    openQuestions: { type: 'array', items: { type: 'string' }, description: '仍待确认/需外部数据的问题' },
  },
  required: ['restated', 'steps', 'conclusion', 'confidence'],
} as const;

@Injectable()
export class DeepReasonTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}
  readonly definition: MCPToolDefinition = {
    name: 'deep_reason',
    description:
      '结构化思维链(CoT)深度推理。对一个需要权衡/多步分析的难题, 显式输出：问题复述→子问题拆解→逐步推理→假设→结论+置信度→待解问题。' +
      '适合"为什么/该怎么权衡/根因分析/复杂判断"这类需要把推理过程摆出来的问题(而非简单查数)。',
    avgDurationSec: 8, preferredTier: 'sonnet', complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要深度推理的问题' },
        context: { type: 'string', description: '可选: 已知背景/数据' },
      },
      required: ['question'],
    },
    estimateCredits: () => 8,
  };
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    const question = String(input?.question ?? '').trim();
    if (!question) {
      return { output: { error: '缺少 question。' }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.1, note: '无问题, 未推理。' } };
    }
    const context = typeof input?.context === 'string' ? input.context.trim() : '';
    const user = context ? `问题：${question}\n\n已知背景/数据：\n${context}` : `问题：${question}`;
    const r = await structured.complete<any>({
      system: DEEP_REASON_SYSTEM, user, schema: DEEP_REASON_SCHEMA as any,
      model: 'sonnet', tenantId: ctx.tenantId, userId: ctx.userId, reasonTag: 'deep_reason', maxRetries: 1,
    });
    if (!r.ok) {
      return { output: { error: `推理失败：${r.error}` }, creditsCharged: 3, provenance: { source: 'mixed', confidence: 0.2, note: '结构化推理调用失败。' } };
    }
    return {
      output: { question, ...r.data },
      artifacts: [{ kind: 'reasoning_trace' as any, data: { question, ...r.data } } as any],
      creditsCharged: 8,
      provenance: { source: 'estimated', confidence: r.data?.confidence ?? 0.5, note: 'LLM 结构化推理(CoT); 结论为推断, 不含编造的真实数字, 外部数据需求见 openQuestions。' },
    };
  }
}

// ── 2) self_consistency_check —— 自洽性投票 ───────────────────────────────
const SC_SYSTEM =
  '你是一个独立判断者。对用户的问题给出**一次独立判断**：简短结论(answer)，若结论本质是一个数值则同时在 numericValue 里给该数值, 并给一句理由(reason)。' +
  '诚实, 不编造具体真实数字(若需外部数据无法判断, answer 说明"数据不足"。)用中文。';

const SC_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string', description: '简短结论' },
    numericValue: { type: 'number', description: '若结论本质是一个数值则填该数值, 否则省略' },
    reason: { type: 'string', description: '一句理由' },
  },
  required: ['answer', 'reason'],
} as const;

@Injectable()
export class SelfConsistencyCheckTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}
  readonly definition: MCPToolDefinition = {
    name: 'self_consistency_check',
    description:
      '自洽性投票(self-consistency)。对同一问题独立采样 N 次(默认4), 聚合：数值型取中位+区间, 类别型取多数票, 并报"一致度"。' +
      '一致度高→可信; 一致度低→说明问题模糊或依据不足, 别轻信单次回答。适合需要稳健性的判断/估算。',
    avgDurationSec: 20, preferredTier: 'sonnet', complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要做自洽投票的问题' },
        samples: { type: 'number', description: '独立采样次数 2-6, 默认4' },
        context: { type: 'string', description: '可选背景' },
      },
      required: ['question'],
    },
    estimateCredits: (input: any) => 3 * Math.max(2, Math.min(Number(input?.samples) || 4, 6)),
  };
  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false });
    const question = String(input?.question ?? '').trim();
    if (!question) {
      return { output: { error: '缺少 question。' }, creditsCharged: 0, provenance: { source: 'mixed', confidence: 0.1, note: '无问题。' } };
    }
    const context = typeof input?.context === 'string' ? input.context.trim() : '';
    const k = Math.max(2, Math.min(Number(input?.samples) || 4, 6));
    const baseUser = context ? `问题：${question}\n\n背景：\n${context}` : `问题：${question}`;

    const results = await Promise.all(
      Array.from({ length: k }, (_, i) =>
        structured
          .complete<any>({
            system: SC_SYSTEM,
            user: `${baseUser}\n\n(这是第 ${i + 1} 次独立判断, 不要参考其他次, 给你自己的判断)`,
            schema: SC_SCHEMA as any,
            model: 'sonnet', tenantId: ctx.tenantId, userId: ctx.userId, reasonTag: 'self_consistency', maxRetries: 0,
          })
          .catch(() => ({ ok: false as const, error: 'err' })),
      ),
    );
    const ok = results.filter((r: any) => r.ok).map((r: any) => r.data);
    if (ok.length === 0) {
      return { output: { error: '所有采样均失败。' }, creditsCharged: 3, provenance: { source: 'mixed', confidence: 0.2, note: '采样失败。' } };
    }

    // 数值聚合
    const nums = ok.map((d) => (typeof d.numericValue === 'number' ? d.numericValue : null)).filter((x): x is number => x != null).sort((a, b) => a - b);
    let numericAgg: any = null;
    if (nums.length >= 2) {
      const median = nums.length % 2 ? nums[(nums.length - 1) / 2] : round2((nums[nums.length / 2 - 1] + nums[nums.length / 2]) / 2);
      const min = nums[0], max = nums[nums.length - 1];
      const spreadPct = median !== 0 ? round2(((max - min) / Math.abs(median)) * 100) : null;
      numericAgg = { median, min, max, n: nums.length, spreadPct };
    }
    // 类别多数票
    const norm = (a: any) => String(a ?? '').trim().toLowerCase().replace(/\s+/g, '');
    const buckets: Record<string, { n: number; sample: string }> = {};
    for (const d of ok) { const key = norm(d.answer); (buckets[key] ??= { n: 0, sample: d.answer }).n++; }
    const ranked = Object.values(buckets).sort((a, b) => b.n - a.n);
    const top = ranked[0];
    const agreement = round2(top.n / ok.length);
    // 一致度即置信度; 数值离散大则下调
    let confidence = agreement;
    if (numericAgg && numericAgg.spreadPct != null && numericAgg.spreadPct > 40) confidence = round2(confidence * 0.7);

    return {
      output: {
        question, samplesRun: ok.length,
        samples: ok.map((d) => ({ answer: d.answer, numericValue: d.numericValue ?? null, reason: d.reason })),
        majorityAnswer: top.sample, agreement, numericAggregate: numericAgg, confidence,
        note:
          `${ok.length} 次独立采样, 多数结论"${top.sample}"(一致度 ${Math.round(agreement * 100)}%)` +
          (numericAgg ? `; 数值中位 ${numericAgg.median}(区间 ${numericAgg.min}~${numericAgg.max}, 离散 ${numericAgg.spreadPct}%)` : '') +
          (agreement < 0.6 ? '。⚠ 一致度偏低, 说明问题模糊/依据不足, 谨慎采信。' : '。'),
      },
      artifacts: [{ kind: 'self_consistency' as any, data: { question, majorityAnswer: top.sample, agreement, numericAgg } } as any],
      creditsCharged: 3 * k,
      provenance: { source: 'estimated', confidence, note: `self-consistency 多次 LLM 采样聚合; 一致度=${Math.round(agreement * 100)}%。结论为推断, 非真实数据。` },
    };
  }
}

export const REASONING_TOOLS = [DeepReasonTool, SelfConsistencyCheckTool];
