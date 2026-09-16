import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { PpcAutopilotService } from '../../ppc-autopilot/ppc-autopilot.service';

/**
 * Workflow action: ppc_autopilot_tick
 *
 * 对单个 PpcGoal 跑一次决策循环。延迟解析 service（与 amazon.action 同打法），
 * 避免 workflow-engine 强依赖 ppc-autopilot 模块导致循环。
 *
 * params: { goalId: string }
 * outputs: { decisionsCreated, decisionsApplied, decisionsPending, anomalyFlag? }
 */
@Injectable()
export class PpcAutopilotTickAction implements WorkflowAction {
  type = 'ppc_autopilot_tick' as any;
  description = 'PPC 自动驾驶 tick：拉指标 → bid engine → LLM rationale → 决策落库（high-risk 走审批）';
  avgDurationSec = 8;
  paramsSchema = {
    goalId: { type: 'string', required: true, description: 'PpcGoal.id' },
  };

  constructor(private readonly moduleRef: ModuleRef) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const goalId = String(params.goalId ?? '').trim();
    if (!goalId) throw new Error('goalId 必填');

    const svc = this.moduleRef.get(PpcAutopilotService, { strict: false });
    const decisions = await svc.tickGoal(ctx.tenantId, goalId);

    const applied = decisions.filter((d: any) => d.status === 'applied').length;
    const pending = decisions.filter((d: any) => d.status === 'pending').length;
    const highRisk = decisions.filter((d: any) => d.riskTier === 'high').length;
    // 异常标志：单次 tick 出 ≥3 条 high-risk 决策 = 投放健康度异常，值得告警
    const anomalyFlag = highRisk >= 3;

    return {
      outputs: {
        decisionsCreated: decisions.length,
        decisionsApplied: applied,
        decisionsPending: pending,
        highRiskCount: highRisk,
        ...(anomalyFlag ? { anomalyFlag: true } : {}),
      },
      summary: `tick: +${decisions.length} (applied ${applied} / pending ${pending}${anomalyFlag ? ' · anomaly' : ''})`,
    };
  }
}
