import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { workflowModelContext } from '../model-context';
import { ToolDispatcherService } from './tool-dispatcher.service';
import { buildCatalog } from './tool-catalog';
import { PlanSchema, buildPlanSystem, buildPlanUser } from './prompts';

/**
 * plan —— 把一个目标拆解成有序、可执行的步骤计划。
 *
 * 用途:
 *   - 作为 agent_loop 的前置"先想清楚再动手"步骤;
 *   - 下游可用 parallel_map / loop 遍历 outputs.steps 逐步执行;
 *   - 给人看的执行预案(plan-and-execute 模式)。
 *
 * 输出 outputs.steps = [{title, detail, suggested_tool}],并附 outputs.titles 便于模板引用。
 */
@Injectable()
export class PlannerAction implements WorkflowAction {
  type = 'plan' as const;
  description = '任务规划:把 goal 拆成有序步骤 [{title, detail, suggested_tool}]';
  avgDurationSec = 5;
  paramsSchema = {
    goal: { type: 'string', required: true, description: '要规划的目标' },
    maxSteps: { type: 'number', required: false, description: '最多几步,默认 6' },
    context: { type: 'string', required: false, description: '背景信息' },
    withTools: { type: 'boolean', required: false, description: '是否把可用工具清单提供给规划器(让它在 suggested_tool 里引用)' },
    model: { type: 'string', required: false, description: 'haiku|sonnet|opus,默认 sonnet' },
  };

  constructor(
    private readonly structured: StructuredOutputService,
    private readonly dispatcher: ToolDispatcherService,
  ) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const goal = String(params.goal ?? '').trim();
    if (!goal) throw new Error('plan: goal 不能为空');
    const maxSteps = clampInt(params.maxSteps, 6, 1, 15);
    const tools = params.withTools ? buildCatalog(this.dispatcher) : undefined;

    const r = await this.structured.completeZod({
      model: pickModel(params.model),
      system: buildPlanSystem(),
      user: buildPlanUser({ goal, maxSteps, tools, context: params.context }),
      schema: PlanSchema,
      maxRetries: 1,
      reasonTag: 'wf_plan',
      ...workflowModelContext(params, ctx),
    });
    if (!r.ok) throw new Error(`plan 失败: ${r.error}`);

    const steps = r.data.steps.slice(0, maxSteps);
    return {
      outputs: {
        rationale: r.data.rationale,
        steps,
        titles: steps.map((s) => s.title),
        count: steps.length,
      },
      summary: `规划出 ${steps.length} 步`,
    };
  }
}

function pickModel(m: any): 'haiku' | 'sonnet' | 'opus' {
  const s = String(m ?? 'sonnet');
  return s === 'haiku' || s === 'opus' ? s : 'sonnet';
}
function clampInt(v: any, dflt: number, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(Math.floor(n), max));
}
