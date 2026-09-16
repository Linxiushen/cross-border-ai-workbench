import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { OpportunityFinderService } from '../../opportunity-finder/opportunity-finder.service';

/**
 * Workflow action: opportunity_scan
 *
 * 接收一个 scanId (上游 createScan 节点产出，或外部 inputs 注入)，
 * 同步执行 runScan，返回 nicheCount + topNiche 概要。
 *
 * 长跑 (>30s) 节点的标准写法 —— 由 executor 把 timeoutSec 调高即可。
 * 用 ModuleRef.get 懒解析服务，避免 workflow-engine 模块写死对所有业务模块的 import。
 */
@Injectable()
export class OpportunityScanAction implements WorkflowAction {
  type = 'opportunity_scan' as const;
  description = '运行一次选品机会扫描：拉取 ASIN、聚类、LLM 打分';
  avgDurationSec = 30;
  paramsSchema = {
    scanId: {
      type: 'string',
      required: true,
      description: 'OpportunityScan.id (通常上游创建)',
    },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const scanId = String(params.scanId ?? '');
    if (!scanId) throw new Error('scanId 必填');

    const svc = this.moduleRef.get(OpportunityFinderService, { strict: false });

    // 显式 tenant 隔离: getScan 内部按 tenantId 校验
    await svc.getScan(ctx.tenantId, scanId);

    const r = await svc.runScan(scanId);
    const detail = await svc.getScan(ctx.tenantId, scanId);
    const topNiche = detail.niches[0]
      ? {
          id: detail.niches[0].id,
          label: detail.niches[0].label,
          scoreOverall: detail.niches[0].scoreOverall,
        }
      : null;

    return {
      outputs: {
        scanId,
        nicheCount: r.nicheCount,
        asinCount: r.asinCount,
        topNiche,
      },
      summary: `选品扫描完成: ${r.nicheCount} niche / ${r.asinCount} ASIN${topNiche ? ` · top: ${topNiche.label}` : ''}`,
    };
  }
}
