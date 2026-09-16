import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { ListingStudioService } from '../../listing-studio/listing-studio.service';

/**
 * `listing_audit` workflow node — runs the COSMO/Rufus audit on an existing
 * ListingDraft (and its latest version) and emits the audit report id, score,
 * and missing-keywords list into the workflow context.
 *
 * The service is resolved lazily via ModuleRef so this action file does not
 * pin a hard dependency on ListingStudioModule's provider graph during boot.
 */
@Injectable()
export class ListingAuditAction implements WorkflowAction {
  type = 'listing_audit' as any; // string literal not yet in WorkflowNodeType union — executor reads by `type` only
  description = '对 Listing 草稿执行 COSMO/Rufus 审计，返回 6 维分数 + 缺失关键词';
  avgDurationSec = 8;
  paramsSchema = {
    listing_draft_id: { type: 'string', required: true, description: 'ListingDraft.id' },
    keyword_bank: {
      type: 'array',
      required: false,
      description: '可选关键词词库；缺省回退 draft.seedKeywords',
    },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const draftId = String(params.listing_draft_id ?? '').trim();
    if (!draftId) throw new Error('listing_draft_id is required');
    const keywordBank = Array.isArray(params.keyword_bank)
      ? params.keyword_bank.filter((x: unknown) => typeof x === 'string')
      : undefined;

    const svc = this.moduleRef.get(ListingStudioService, { strict: false });
    const report = await svc.auditDraft(ctx.tenantId, ctx.userId, draftId, { keywordBank });

    return {
      outputs: {
        auditReportId: report.id,
        score: report.cosmoScore,
        sectionScores: report.sectionScores,
        missingKeywords: report.missingKeywords,
        recommendations: report.recommendations,
      },
      summary: `COSMO ${report.cosmoScore}/100 · missing ${(report.missingKeywords as unknown as string[])?.length ?? 0} kw`,
    };
  }
}
