import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MCPTool, MCPToolContext, MCPToolResult, MCPToolDefinition } from '../mcp.types';
import { ReviewMiningService } from '../../modules/review-mining/review-mining.service';

/**
 * MCP tool `review_mine` — 给 agent / workflow 调用的 VOC 入口.
 *
 * 与 controller / workflow action 共享同一个 ReviewMiningService; 这里走 ModuleRef 懒解析
 * 以避免在 MCPModule 里硬 import ReviewMiningModule (那样会在跨模块顺序上出问题).
 */
@Injectable()
export class ReviewMineTool implements MCPTool {
  readonly definition: MCPToolDefinition = {
    name: 'review_mine',
    description:
      'VOC 评论挖掘. 给定 ASIN, 聚类评论并提取 痛点 / 功能请求 / 使用场景, 输出可直接灌入 listing-studio 的结构化建议.' +
      '⚠ 数据来源: 若租户已接入 SP-API (AMAZON_SP_API_REFRESH_TOKEN 配置) 评论是真实拉取; 未接入时 ingestReviews 会写入 8-32 条占位英文 review (review stub templates)。' +
      'tool_result.provenance.source 会反映是 "real" / "cached_real" 还是 "synthetic" — 调用方必须先读 provenance 再引用数字。' +
      '⚠ overallSentiment / supportCount / 痛点频次 在 synthetic 模式下不反映真实用户声音。' +
      '回复用户时若 provenance.source != "real" 必须明示数据来源。',
    avgDurationSec: 18,
    preferredTier: 'sonnet',
    complexity: 'medium',
    cache: { ttlSeconds: 1800 }, // 30 min — 评论集变化不算快
    likelyFollowedBy: ['listing_generation', 'competitor_compare'],
    input_schema: {
      type: 'object',
      properties: {
        asin: { type: 'string', description: 'Amazon ASIN' },
        marketplace: { type: 'string', enum: ['US', 'UK', 'DE', 'JP', 'FR', 'IT', 'ES', 'CA', 'MX', 'AU'] },
        since: { type: 'string', description: '只分析 since 之后的评论 (ISO 时间)' },
      },
      required: ['asin', 'marketplace'],
    },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const toolUseId = (ctx as any).toolUseId as string | undefined;
    const emit = (phase: string, ratio?: number, detail?: string) => {
      if (toolUseId && ctx.emit) ctx.emit({ type: 'tool_progress', toolUseId, phase, ratio, detail });
    };

    const svc = this.moduleRef.get(ReviewMiningService, { strict: false });
    const asin = String(input.asin ?? '').trim();
    const marketplace = String(input.marketplace ?? 'US').trim();

    emit('ingesting_reviews', 0.15, `pulling reviews for ${asin}`);
    try {
      // Honest default: no fabrication. Demo seeding only when SEED_DEMO_DATA=true.
      await svc.ingestReviews(ctx.tenantId, asin, marketplace, 'sp_api', {
        seedDemo: process.env.SEED_DEMO_DATA === 'true',
      });
    } catch {
      // 已经入过库或者真实 SP-API 暂时不可达, 都不阻塞主题挖掘
    }

    emit('clustering', 0.5, 'embedding cluster + LLM theme labeling');
    let report: Awaited<ReturnType<typeof svc.extractThemes>>;
    try {
      report = await svc.extractThemes(ctx.tenantId, asin, input.since);
    } catch (err: any) {
      // extractThemes throws THREE distinct errors — do NOT collapse them all
      // into a single "no reviews" message (that falsely tells the user there
      // is no customer data even when reviews exist and only the AI step or the
      // input was at fault).
      const msg: string = err?.message ?? String(err);
      const isNotFound = err instanceof NotFoundException;
      const isBadRequest = err instanceof BadRequestException;
      // Invalid `since` date — a user-input problem; surface the validation msg.
      if (isBadRequest && /not a valid date/i.test(msg)) {
        return {
          output: {
            asin,
            marketplace,
            error: msg,
            _warning:
              'The `since` value is not a valid ISO date — adjust it and retry. Reviews were not analyzed.',
          },
          artifacts: [],
          creditsCharged: 0,
          provenance: {
            source: 'synthetic' as const,
            confidence: 0,
            note: `review_mine could not run: invalid \`since\` input (${msg}).`,
          },
        };
      }
      // AI clustering call failed — reviews may well EXIST (even real SP-API
      // rows). Do NOT claim there is no customer data; report a transient
      // failure so the user retries instead of (wrongly) binding SP-API.
      if (isBadRequest) {
        return {
          output: {
            asin,
            marketplace,
            error: msg,
            _warning:
              'AI theme analysis temporarily failed. Reviews for this ASIN may exist — this is NOT a "no data" ' +
              'condition. Please retry shortly; do not assume the review source is unbound.',
          },
          artifacts: [],
          creditsCharged: 0,
          provenance: {
            source: 'synthetic' as const,
            confidence: 0,
            note:
              'review_mine could not produce a VOC report because the AI clustering call failed (transient). ' +
              'Reviews may exist; retry the call.',
          },
        };
      }
      // NotFoundException (or anything else) → genuinely no reviews stored.
      // Honest "no data" result instead of fabricating placeholder reviews.
      void isNotFound;
      return {
        output: {
          asin,
          marketplace,
          themes: [],
          painPoints: [],
          featureRequests: [],
          _warning:
            'No reviews are stored for this ASIN. The review collector no longer fabricates placeholder ' +
            'reviews — bind Amazon SP-API (or upload reviews) so the VOC pipeline has real customer voice.',
        },
        artifacts: [],
        creditsCharged: 0,
        provenance: {
          source: 'synthetic' as const,
          confidence: 0,
          note:
            'review_mine found no reviews for this ASIN and did not synthesize any. ' +
            'Bind a real review source (SP-API / upload) to generate a VOC report.',
        },
      };
    }
    emit('synthesizing', 0.9, 'writing narrative');

    const themes = report.themes.map((t) => ({
      label: t.label,
      kind: t.kind,
      summary: t.summary,
      supportCount: t.supportCount,
    }));
    const painPoints = report.painPoints.map((p) => ({
      label: p.label,
      summary: p.summary,
      supportCount: p.supportCount,
    }));
    const featureRequests = report.featureRequests.map((f) => ({
      label: f.label,
      summary: f.summary,
      supportCount: f.supportCount,
    }));

    // ReviewMiningService.ingestReviews falls back to stub English review
    // templates when no SP-API credentials are bound. The report exposes a
    // `provenance` field when those templates were used; if absent we
    // conservatively flag as 'synthetic' so the LLM hedges.
    const reportProv = (report as any).provenance as
      | { source: 'real' | 'cached_real' | 'synthetic' | 'mixed'; note?: string }
      | undefined;
    const provenance = reportProv ?? {
      source: 'synthetic' as const,
      confidence: 0,
      note:
        'review_mine ingest path returned stub English templates (no real SP-API reviews). ' +
        'Themes / pain points / feature requests are LLM clustering over those stubs. ' +
        'Bind Amazon SP-API for real customer reviews.',
    };

    // Warning text must match the provenance: 'mixed' means a portion of the
    // reviews ARE real SP-API rows, so we must NOT flatly deny any real data.
    // - real/cached_real → no warning (data is trustworthy)
    // - mixed → partially-real wording (reuse the service's own note when present)
    // - synthetic (or anything else) → fully-synthetic warning
    let warning: string | undefined;
    if (provenance.source === 'real' || provenance.source === 'cached_real') {
      warning = undefined;
    } else if (provenance.source === 'mixed') {
      warning =
        provenance.note ??
        'Underlying reviews are a mix of real SP-API rows and stub templates — themes are PARTIALLY real. Treat sentiment / supportCount as approximate.';
    } else {
      warning =
        'Themes / sentiment / supportCount derived from stub review templates, NOT real Amazon reviews. The VOC narrative reflects synthesized inputs. Bind Amazon SP-API for live reviews.';
    }

    return {
      output: {
        reportId: report.id,
        asin: report.asin,
        marketplace: report.marketplace,
        overallSentiment: report.overallSentiment,
        narrative: report.narrative,
        themes,
        painPoints,
        featureRequests,
        _warning: warning,
      },
      artifacts: [
        {
          kind: 'json' as const,
          id: report.id,
          text: `VOC report for ${asin} — ${themes.length} themes, ${painPoints.length} pain points (${provenance.source})`,
        },
      ],
      creditsCharged: 120,
      provenance,
    };
  }
}
