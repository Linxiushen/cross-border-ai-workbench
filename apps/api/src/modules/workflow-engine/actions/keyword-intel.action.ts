import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { KeywordIntelService } from '../../keyword-intel/keyword-intel.service';

/**
 * KeywordReverseAsinAction — 把 KeywordIntelService.reverseAsin 暴露成工作流节点。
 *
 * 用 ModuleRef.get(..., { strict: false }) 懒解析,避免 workflow-engine 强依赖 keyword-intel
 * 模块(后者也间接依赖 structured / embedding,显式 import 会扩大循环耦合面)。
 *
 * 该节点类型暂未加进 WorkflowNodeType union —— 注册到 ActionRegistry 后,executor
 * 通过 `as any` cast 仍可调度;后续可在 union 里补一条 'keyword_reverse_asin'。
 */
@Injectable()
export class KeywordReverseAsinAction implements WorkflowAction {
  type = 'keyword_reverse_asin' as any;
  description = '关键词情报 — 给定竞品 ASIN 列表,反查它们正在拿流量的关键词并聚类';
  avgDurationSec = 18;
  paramsSchema = {
    asins: { type: 'array', required: true, description: '竞品 ASIN 列表(最多 20 个)' },
    marketplace: { type: 'string', required: true, description: 'US / UK / DE / JP / ...' },
    depth: { type: 'number', required: false, description: '挖词深度(预留;当前固定 LLM 返回 30-60)' },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const asins = Array.isArray(params.asins) ? params.asins.map(String) : [];
    const marketplace = String(params.marketplace ?? 'US');
    if (asins.length === 0) throw new Error('asins required');

    const svc = this.moduleRef.get(KeywordIntelService, { strict: false });
    const r = await svc.reverseAsin(ctx.tenantId, asins, marketplace);

    // 顺手把 top 词读出来给下游消费
    const topTerms: any[] = [];
    try {
      const listed = await svc.listTerms(ctx.tenantId, { limit: 20 });
      topTerms.push(...listed.items.map((t: any) => ({ term: t.term, intent: t.intent, clusterId: t.clusterId })));
    } catch {
      // ignore
    }

    return {
      outputs: {
        jobId: r.jobId,
        termCount: r.persistedTerms,
        clusters: r.clusters,
        topTerms,
      },
      summary: `keyword_reverse_asin asins=${asins.length} → terms=${r.persistedTerms} clusters=${r.clusters}`,
      creditsCharged: 60,
    };
  }
}
