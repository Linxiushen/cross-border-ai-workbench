import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { SelfConsistencyService } from '../../modules/structured/self-consistency.service';
import { StructuredOutputService, StructuredJSONSchema } from '../../modules/structured/structured-output.service';
import { gatherGrounding, groundingPromptBlock, groundedProvenance } from './tool-grounding';

@Injectable()
export class AdOptimizeTool implements MCPTool {
  private readonly logger = new Logger(AdOptimizeTool.name);
  constructor(
    private readonly moduleRef: ModuleRef,
    @Optional() private readonly consistency?: SelfConsistencyService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'ad_optimize',
    description:
      'Amazon / TikTok 广告 ACOS 优化建议。输入当前 ACOS / 目标 ACOS / 月广告花费，返回 5 条 actionable 建议（加价 / 加否定词 / 切自动→手动 / 暂停低效 / 时段优化）。' +
      '建议会**联网搜索 2026 最新 PPC 优化实践**作 grounding（WEB_SEARCH_PROVIDER 配了才有）；联网命中时 5 条 action/impact 由 LLM 基于真实资料重写，provenance.source 标 "mixed"。' +
      '⚠ gap_pct = current_acos − target_acos；estimated_monthly_savings_usd = 0.5 × (gap/current) × spend（clamp 到 ≥0）的**确定性启发式估算**（非真实预测），即使联网也不变。' +
      '未联网时退回基于阈值规则的模板建议，provenance.source 标 "estimated"。' +
      '回复用户时必须明示"savings 与影响数字为粗估，实际取决于关键词具体表现"。',
    avgDurationSec: 3,
    preferredTier: 'opus',
    complexity: 'high',
    input_schema: {
      type: 'object',
      properties: {
        current_acos: { type: 'number', description: '当前 ACOS（百分比，如 35）' },
        target_acos: { type: 'number', description: '目标 ACOS' },
        monthly_ad_spend_usd: { type: 'number', description: '月广告花费' },
        marketplace: { type: 'string' },
        consensus: { type: 'boolean', description: '启用 self-consistency: 用 3 个 LLM 投票决定最重要的优化方向，提高 priority #1 准确度' },
      },
      required: ['current_acos'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const current: number = input.current_acos;
    const target: number = input.target_acos ?? 25;
    const gap = current - target;
    const marketplace: string | undefined = input.marketplace;
    const recs: Array<{ priority: number; action: string; impact: string }> = [];

    if (gap > 15) {
      recs.push({ priority: 1, action: '暂停 CTR < 0.3% 的关键词', impact: `预计降 ACOS ${Math.min(gap * 0.4, 8).toFixed(1)}%` });
      recs.push({ priority: 2, action: '为最近 7 天搜索词加 5-10 个否定词（重点：search-term-report）', impact: `预计降 ACOS ${(gap * 0.3).toFixed(1)}%` });
    }
    recs.push({ priority: 3, action: '把自动广告里 CTR > 1% 的 search term 升级到手动 exact-match', impact: `提升转化率 15-25%，间接降 ACOS` });
    if (gap > 5) {
      recs.push({ priority: 4, action: 'TOS 出价 +20%，PLA bid 调整为 dayparting（晚 7-11 点 +30%）', impact: `集中预算到高转化时段` });
    }
    recs.push({ priority: 5, action: '审查 Listing 转化率：标题/A+/主图 → 转化率每涨 1% ACOS 同比降 4-5%', impact: `根本性优化` });

    // ── Grounding：联网搜 2026 最新 PPC 降 ACOS 实践，让建议贴合真实战术（不凭空编）──
    const g = await gatherGrounding(this.moduleRef, {
      query: `Amazon ${marketplace ?? ''} PPC ACOS reduction best practices 2026 negative keywords dayparting bid optimization`,
      market: marketplace,
      count: 6,
    });

    // ── 联网命中：用 LLM 把 5 条 action/impact 重写成当前真实战术（只要短句，不要长文）──
    // rewroteRecs 记录 LLM 是否真的重写了模板；只有为 true 时才能声称建议已被重新 grounding。
    let rewroteRecs = false;
    if (g.source !== 'none') {
      const rewritten = await this.rewriteRecsFromGrounding(recs, { current, target, gap, marketplace, monthlySpend: input.monthly_ad_spend_usd, grounding: g }, ctx);
      if (rewritten) {
        for (let i = 0; i < recs.length && i < rewritten.length; i++) {
          if (rewritten[i]?.action) recs[i].action = rewritten[i].action;
          if (rewritten[i]?.impact) recs[i].impact = rewritten[i].impact;
        }
        rewroteRecs = true;
      }
    }

    // Self-consistency: 投票决定哪个方向应该优先 —— 数据相同时多 LLM 视角通常比单一启发式准
    let topPriorityDecision: { category: string; votes: number; unanimous: boolean } | undefined;
    if (input.consensus && this.consistency) {
      const recList = recs.slice(0, 5).map((r, i) => `[${String.fromCharCode(65 + i)}] ${r.action}`).join('\n');
      const cs = await this.consistency.complete({
        system:
          'You pick the highest-leverage ad optimization action given a seller\'s ACOS situation. ' +
          'Consider: short-term ACOS reduction vs sustainable improvement, risk of overcorrection, marketplace specifics. ' +
          'Output ONLY the single letter (A/B/C/D/E) of the action that should be tackled first.',
        user:
          `Current ACOS: ${current}%\nTarget: ${target}%\nGap: ${gap.toFixed(1)}pp\n` +
          `Marketplace: ${marketplace ?? 'unspecified'}\n` +
          `Monthly spend: $${input.monthly_ad_spend_usd ?? 'unknown'}\n\n` +
          `Candidate actions:\n${recList}\n` +
          `${groundingPromptBlock(g, 'PPC 优化最新实践')}\n\nWhich letter should be #1 priority?`,
        answerTag: 'letter',
        n: 3,
        temperatures: [0.2, 0.5, 0.7],
        caseInsensitive: true,
        model: 'haiku',
        reasonTag: 'ad_optimize_consensus',
      });
      if ('answer' in cs) {
        const idx = cs.answer.toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < recs.length) {
          // 把投票胜出的 action 提到 priority 1，其余顺次下移
          const picked = recs[idx];
          const remaining = recs.filter((_, i) => i !== idx);
          recs.splice(0, recs.length, { ...picked, priority: 1 }, ...remaining.map((r, i) => ({ ...r, priority: i + 2 })));
          topPriorityDecision = {
            category: picked.action.slice(0, 40),
            votes: cs.ballots.length,
            unanimous: cs.unanimous,
          };
        }
      }
    }

    // 只有 LLM 真重写了模板才算"建议已被重新 grounding"；联网取到资料但重写失败时不得这么声称。
    const recsGrounded = g.source !== 'none' && rewroteRecs;
    // estimated_monthly_savings_usd = 0.5 × (gap/current) × spend。
    // 仅在 current 为有效正数时计算；current<=0/非有限数无法算比例，clamp 到 >=0 避免出现负"节省额"。
    const spend = input.monthly_ad_spend_usd;
    const canEstimateSavings = typeof spend === 'number' && Number.isFinite(spend) && Number.isFinite(current) && current > 0;
    const estimatedMonthlySavings = canEstimateSavings
      ? +Math.max(0, spend * (gap / current) * 0.5).toFixed(0)
      : null;
    return {
      output: {
        current_acos: current,
        target_acos: target,
        gap_pct: +gap.toFixed(1),
        recommendations: recs,
        estimated_monthly_savings_usd: estimatedMonthlySavings,
        ...(topPriorityDecision ? { priority_decided_by: 'self_consistency', priority_consensus: topPriorityDecision } : { priority_decided_by: 'heuristic' }),
        grounding: recsGrounded
          ? { source: g.source, provider: g.provider, resultCount: g.resultCount }
          : { source: 'none' },
        _warning:
          'estimated_monthly_savings_usd is a heuristic projection (0.5 × (gap/current) × spend, clamped at 0), not a forecast from real campaign data. ' +
          (recsGrounded
            ? 'Recommendations have been re-grounded against current (2026) PPC best-practice web results; verify against your actual search-term report before applying.'
            : 'Recommendations are rule-based templates (no LLM re-grounding applied this call); verify against your actual search-term report before applying.'),
      },
      artifacts: [
        { kind: 'text' as const, text: recs.map((r) => `${r.priority}. ${r.action}\n   → ${r.impact}`).join('\n\n') },
      ],
      creditsCharged: 30,
      provenance: groundedProvenance(
        {
          source: 'estimated',
          confidence: 0.5,
          note:
            'ad_optimize math runs over user-supplied current_acos / target_acos (real inputs, real arithmetic). ' +
            'estimated_monthly_savings_usd is a coarse 0.5×(gap/current)×spend heuristic (clamped at 0), NOT a tested forecast. ' +
            'The 5-rec list is a rule-based template — not derived from live Amazon Ads / TikTok Ads API.',
        },
        // 仅当 LLM 真的基于联网资料重写了建议，才把 provenance 升级为 'mixed'；
        // 否则建议仍是规则模板，保持 'estimated' 诚实降级。
        recsGrounded ? g : { ...g, source: 'none' },
      ),
    };
  }

  /**
   * 联网命中时，用 LLM 把 5 条建议的 action/impact 用真实资料重写成当前战术。
   * 只要短句（每条 action ≤30 字、impact ≤20 字），不要长文；savings/gap 算术不交给 LLM。
   * 失败/无 LLM 时返回 null —— 调用方保留原模板建议（诚实降级）。
   */
  private async rewriteRecsFromGrounding(
    recs: Array<{ priority: number; action: string; impact: string }>,
    o: { current: number; target: number; gap: number; marketplace?: string; monthlySpend?: number; grounding: Awaited<ReturnType<typeof gatherGrounding>> },
    ctx: MCPToolContext,
  ): Promise<Array<{ action: string; impact: string }> | null> {
    const structured = this.moduleRef.get(StructuredOutputService, { strict: false }) as StructuredOutputService | undefined;
    if (!structured) return null;

    const recList = recs.map((r, i) => `${i + 1}. ${r.action}（影响：${r.impact}）`).join('\n');
    try {
      const r = await structured.complete<{ recommendations: Array<{ action: string; impact: string }> }>({
        system:
          '你是 Amazon/TikTok PPC 优化专家。给你一份卖家 ACOS 现状、一组「待优化建议模板」、以及联网搜到的 2026 最新降 ACOS 实践资料。' +
          '请把这 5 条建议逐条重写，使其反映资料里出现的当前真实战术（否定词、dayparting、bid 策略、自动→手动、Listing 转化率等），保持同样的条数与大致主题次序。' +
          '硬要求：每条 action 是一句可执行短句（≤30 个汉字/词），impact 是一句简短影响描述（≤20 个汉字/词，可含百分比区间）；' +
          '**绝不要编造**具体 ASIN、BSR、确切月搜索量等无法从资料证实的数字；只提炼资料里真实出现的信号。只通过 respond_with_structured_output 返回 JSON。',
        user:
          `卖家现状：当前 ACOS ${o.current}%，目标 ${o.target}%，gap ${o.gap.toFixed(1)}pp，市场 ${o.marketplace ?? 'unspecified'}，月花费 $${o.monthlySpend ?? 'unknown'}。\n\n` +
          `待重写的 5 条建议模板：\n${recList}\n` +
          `${groundingPromptBlock(o.grounding, 'PPC 优化最新实践')}\n\n` +
          `请输出正好 ${recs.length} 条重写后的 action/impact（次序与上面一一对应）。`,
        schema: REWRITE_SCHEMA,
        model: 'sonnet',
        maxRetries: 1,
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        reasonTag: 'ad_optimize',
      });
      if (r.ok && Array.isArray(r.data?.recommendations) && r.data.recommendations.length) {
        return r.data.recommendations.map((x) => ({
          action: typeof x?.action === 'string' ? x.action.trim() : '',
          impact: typeof x?.impact === 'string' ? x.impact.trim() : '',
        }));
      }
    } catch (e: any) {
      this.logger.warn(`ad_optimize grounding rewrite failed: ${e?.message ?? e}`);
    }
    return null;
  }
}

const REWRITE_SCHEMA: StructuredJSONSchema = {
  type: 'object',
  properties: {
    recommendations: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      description: '重写后的建议（条数与输入模板一致，3-5 条），次序与输入模板一一对应',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', description: '可执行短句，≤30 字/词' },
          impact: { type: 'string', description: '简短影响描述，≤20 字/词' },
        },
        required: ['action', 'impact'],
      },
    },
  },
  required: ['recommendations'],
};
