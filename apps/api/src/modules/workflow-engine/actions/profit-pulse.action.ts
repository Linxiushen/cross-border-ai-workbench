import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { ProfitPulseService } from '../../profit-pulse/profit-pulse.service';

/**
 * profit_rollup —— workflow node that triggers a profit-pulse rollup for the tenant.
 *
 * 不接 account_id —— rollup 是 tenant 级 (跨所有 amazon accounts), 与 amazon.action 不同。
 * 通过 ModuleRef 懒解析 ProfitPulseService, 避免 workflow-engine 强依赖 ProfitPulseModule。
 */
@Injectable()
export class ProfitRollupAction implements WorkflowAction {
  type = 'profit_rollup' as any;
  description = '聚合该租户的真利润快照 (含异常检测); 默认 30 天回溯, 可指定 period 与 since';
  avgDurationSec = 10;
  paramsSchema = {
    period: { type: 'string', required: true, description: 'd | w | m' },
    since: { type: 'string', required: false, description: '起始时间 ISO 字符串' },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const period = String(params.period ?? 'd');
    if (!['d', 'w', 'm'].includes(period)) {
      throw new Error(`period 必须是 d/w/m, 收到: ${period}`);
    }
    const since = params.since ? String(params.since) : undefined;
    const svc = this.moduleRef.get(ProfitPulseService, { strict: false });
    const r = await svc.runRollup(ctx.tenantId, period as 'd' | 'w' | 'm', since);
    return {
      outputs: {
        runId: r.runId,
        snapshotsWritten: r.snapshotsWritten,
        anomaliesFound: r.anomaliesFound,
      },
      summary: `利润聚合 +${r.snapshotsWritten} snapshots / ${r.anomaliesFound} 异常`,
    };
  }
}
