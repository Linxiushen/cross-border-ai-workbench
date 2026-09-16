import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { ListingStudioService } from '../../modules/listing-studio/listing-studio.service';

/**
 * `listing_audit` MCP tool — agent-facing wrapper around ListingStudioService.auditDraft.
 *
 * Two entry shapes:
 *   - { listingDraftId } — audit an existing draft (preferred).
 *   - { asin, keywordBank? } — convenience: look up the most recent draft for this
 *     tenant+asin and audit it. If none exists the tool errors (cannot fabricate a draft;
 *     creation is a user-intent action).
 */
@Injectable()
export class ListingAuditTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'listing_audit',
    description:
      '对 Listing 草稿执行 COSMO/Rufus 审计：返回 6 维分数（content / optimization / search-terms / merchandising / offers / rufus）与具体的改写建议。优先用 listingDraftId；若只给 ASIN，会尝试匹配当前租户最近一条该 ASIN 的草稿。' +
      '✓ 数据来源: 真实读取 ListingDraft (Prisma)；missingKeywords 为确定性覆盖率计算；评分与 recommendations 由 LLM 评判。' +
      '若联网搜索可用，会拉取真实竞品 listing / 买家问题作 grounding，让 Rufus 分数与建议贴合真实市场（provenance.source="mixed"）；否则为纯 LLM 评判（provenance.source="estimated"）。' +
      '⚠ COSMO 分数是 AI 评估（即便有 grounding 也非 Amazon 官方 Rufus API 真实评分）。回复用户时应说"AI 评估"而非"Amazon 实际评分"。',
    avgDurationSec: 7,
    preferredTier: 'sonnet',
    complexity: 'medium',
    likelyFollowedBy: ['listing_generate'],
    input_schema: {
      type: 'object',
      properties: {
        listingDraftId: { type: 'string', description: 'ListingDraft.id（首选）' },
        asin: { type: 'string', description: 'ASIN — 备选入口；查不到草稿则报错' },
        keywordBank: {
          type: 'array',
          items: { type: 'string' },
          description: '可选关键词词库；缺省回退 draft.seedKeywords',
        },
      },
    },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const svc = this.moduleRef.get(ListingStudioService, { strict: false });

    let draftId: string | undefined = input?.listingDraftId;
    if (!draftId && input?.asin) {
      // Lazy-look up the most recent draft for this tenant+asin via the service's listDrafts.
      const listed = await svc.listDrafts(ctx.tenantId, { limit: 50 } as any);
      const match = (listed.items as Array<{ id: string; asin: string | null }>).find(
        (d) => d.asin === String(input.asin),
      );
      draftId = match?.id;
    }
    if (!draftId) {
      throw new Error('listing_audit requires `listingDraftId` or an `asin` matching an existing draft');
    }

    const report = await svc.auditDraft(ctx.tenantId, ctx.userId, draftId, {
      keywordBank: Array.isArray(input?.keywordBank) ? input.keywordBank : undefined,
    });
    const grounded = (report as { grounded?: boolean }).grounded === true;

    return {
      output: {
        listingDraftId: draftId,
        score: report.cosmoScore,
        sectionScores: report.sectionScores,
        recommendations: report.recommendations,
        missingKeywords: report.missingKeywords,
        grounded,
        auditReportId: report.id,
        _note: grounded
          ? 'COSMO scores are AI JUDGMENTS, but this audit grounded the Rufus answer-coverage sub-score and ' +
            'recommendations against REAL competitor listings / shopper questions pulled from live web search. ' +
            'missingKeywords is deterministic (keyword-coverage). Still quote scores as "AI-assessed score X/100", ' +
            'not Amazon-verified — but the recommendations reflect real market context.'
          : 'COSMO scores are LLM JUDGMENTS over the listing draft (no live web grounding this run). They reflect ' +
            'best-effort rubric application, not a measured ranking signal — quote them as "AI-assessed score X/100" ' +
            'rather than as Amazon-verified.',
      },
      artifacts: [
        {
          kind: 'json',
          id: String(report.id),
          text: `COSMO ${report.cosmoScore}/100 (AI-assessed${grounded ? ', web-grounded' : ''})`,
        },
      ],
      creditsCharged: 30,
      provenance: {
        source: grounded ? 'mixed' : 'estimated',
        confidence: grounded ? 0.72 : 0.6,
        note: grounded
          ? 'listing_audit returns AI-derived COSMO scores over a real ListingDraft (real input); missingKeywords is ' +
            'deterministic. The Rufus sub-score + recommendations were grounded against real competitor listings / ' +
            'shopper questions from live web search. Scores are still model judgments (not measured search-rank/conversion); ' +
            'recommendations are AI suggestions that may need human pruning before applying.'
          : 'listing_audit returns LLM-derived COSMO scores over a real ListingDraft (real input); missingKeywords is ' +
            'deterministic. No live web grounding this run. Scores are model judgments, not measured search-rank or ' +
            'conversion data. recommendations are AI suggestions that may need human pruning before applying.',
      },
    };
  }
}
