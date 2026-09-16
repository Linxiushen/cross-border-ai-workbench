import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { PpcAutopilotService } from '../../modules/ppc-autopilot/ppc-autopilot.service';

/**
 * MCP tool: ppc_autopilot_tick
 *
 * 让 Agent 在对话循环里手动触发某个 PPC 目标的决策刷新。
 * 服务被懒解析（避免 mcp 模块直接 import ppc-autopilot 引入循环）。
 *
 * input: { goalId }
 * output: { decisions[], summary }
 */
@Injectable()
export class PpcAutopilotTickTool implements MCPTool {
  constructor(private readonly moduleRef: ModuleRef) {}

  readonly definition: MCPToolDefinition = {
    name: 'ppc_autopilot_tick',
    description:
      '为指定 PpcGoal 跑一次自动驾驶决策循环（拉广告指标 → bid engine → LLM rationale → 落 PpcDecision）。' +
      '返回本次产生的决策清单与摘要。高风险决策会自动置为 pending，等用户审批。' +
      '⚠ 数据来源: 上游广告指标 (AmazonAdCampaign) 在租户未接入 Ads API 时由 ads-sync mockCampaigns 合成 — impressions/clicks/spend 是占位。决策本身（action / riskTier / rationale）是真实写入 PpcDecision 表的。' +
      '调用结果 provenance.source 取决于广告数据是否真实接入: 已接入 ads API → "cached_real"，否则 → "synthetic"。' +
      '⚠ predictedImpact 是 bid engine 的估算值；rationale 是 LLM 写的解读。回复用户时应明确"决策已落库但底层指标可能为演示数据"。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'high',
    requiresApproval: true, // 高影响：触动真实出价
    input_schema: {
      type: 'object',
      properties: {
        goalId: { type: 'string', description: 'PpcGoal.id（必须属于当前租户）' },
      },
      required: ['goalId'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const goalId = String(input?.goalId ?? '').trim();
    if (!goalId) throw new Error('goalId 必填');

    const svc = this.moduleRef.get(PpcAutopilotService, { strict: false });
    const decisions = await svc.tickGoal(ctx.tenantId, goalId);

    const applied = decisions.filter((d: any) => d.status === 'applied').length;
    const pending = decisions.filter((d: any) => d.status === 'pending').length;

    // PpcDecision rows are real DB writes. Underlying AmazonAdCampaign metrics
    // are 'cached_real' when a live Ads API sync populated them, OR 'synthetic'
    // via the ads-sync mockCampaigns seeder otherwise. tickGoal decorates the
    // returned array with `.provenance` reflecting that. If for any reason the
    // service did not attach it, default to the honest under-claim 'synthetic'
    // (NOT 'mixed', which would over-claim a real data component).
    const svcProv = (decisions as any).provenance as
      | { source: 'real' | 'cached_real' | 'seeded_demo' | 'synthetic' | 'mixed'; confidence?: number; note?: string }
      | undefined;
    const provenance = svcProv ?? {
      source: 'synthetic' as const,
      confidence: 0.3,
      freshness: new Date().toISOString(),
      note:
        'PpcDecision rows are real DB writes, BUT the underlying campaign metrics could not be confirmed as a live ' +
        'Amazon Ads API sync — treated as SYNTHETIC (ads-sync mockCampaigns seeder placeholders). ' +
        'rationale + predictedImpact are LLM judgments — treat as suggestions, not forecasts.',
      breakdown: {
        decisions: 'real' as const,
        adMetrics: 'synthetic' as const,
        rationale: 'estimated' as const,
        predictedImpact: 'estimated' as const,
      },
    };

    return {
      output: {
        goalId,
        decisions: decisions.map((d: any) => ({
          id: d.id,
          action: d.action,
          riskTier: d.riskTier,
          status: d.status,
          rationale: d.rationale,
          predictedImpact: d.predictedImpact,
        })),
        summary: {
          created: decisions.length,
          applied,
          pending,
        },
        _note:
          'Decisions persisted. Their effect on real ads only applies when Amazon Ads API is connected — otherwise this is a dry-run over mock campaigns. ' +
          'predictedImpact is LLM estimation.',
      },
      artifacts: [
        {
          kind: 'text',
          text: decisions.length === 0
            ? '本次未产生任何决策（指标已在目标内 / 数据不足）。'
            : decisions
                .map((d: any) => `[${d.riskTier}] ${d.action} — ${d.rationale}`)
                .join('\n'),
        },
      ],
      // No decisions produced => no LLM rationale work happened => no charge.
      creditsCharged: decisions.length === 0 ? 0 : 40,
      provenance,
    };
  }
}
