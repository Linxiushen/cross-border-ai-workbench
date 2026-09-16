import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { ReviewMiningService } from '../../review-mining/review-mining.service';

/**
 * Workflow action `review_mine` — 在 workflow DAG 里调用 VOC pipeline.
 *
 * 设计与 amazon.action.ts 一致: 用 ModuleRef 懒解析 ReviewMiningService, 避免改 module imports.
 * 节点输出: { reportId, themeCount, painPoints[] } —— 下游节点可用 {{node.outputs.painPoints}} 引用.
 */
@Injectable()
export class ReviewMineAction implements WorkflowAction {
  type = 'review_mine' as const;
  description =
    '运行 VOC 评论挖掘 pipeline: 给定 ASIN, 自动聚类评论并提取 痛点 / 功能请求 / 使用场景 / 称赞.';
  avgDurationSec = 18;
  paramsSchema = {
    asin: { type: 'string', required: true, description: 'Amazon ASIN' },
    marketplace: { type: 'string', required: true, description: '市场 e.g. US / UK / DE' },
    since: { type: 'string', required: false, description: '只分析 since 之后的评论 (ISO 时间)' },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const asin = String(params.asin ?? '').trim();
    const marketplace = String(params.marketplace ?? '').trim();
    if (!asin) throw new Error('asin 必填');
    if (!marketplace) throw new Error('marketplace 必填');

    const svc = this.moduleRef.get(ReviewMiningService, { strict: false });

    // 保证有评论可分析: 先尝试一次 ingest (stub / 已存在不会重复爆)
    try {
      await svc.ingestReviews(ctx.tenantId, asin, marketplace, 'sp_api');
    } catch (e: any) {
      ctx.emit?.({ phase: 'ingest_skipped', detail: e?.message ?? 'ingest failed but continuing' });
    }

    ctx.emit?.({ phase: 'clustering', ratio: 0.4, detail: 'embedding cluster + LLM 主题打标' });
    const report = await svc.extractThemes(ctx.tenantId, asin, params.since);

    const painPoints = (report.painPoints ?? []).map((p) => ({
      label: p.label,
      summary: p.summary,
      supportCount: p.supportCount,
    }));

    return {
      outputs: {
        reportId: report.id,
        themeCount: report.themes.length,
        painPoints,
        featureRequests: (report.featureRequests ?? []).map((f) => ({ label: f.label, summary: f.summary })),
        overallSentiment: report.overallSentiment,
      },
      summary: `VOC: ${report.themes.length} 主题 (痛点 ${painPoints.length}), 整体情感=${report.overallSentiment}`,
    };
  }
}
