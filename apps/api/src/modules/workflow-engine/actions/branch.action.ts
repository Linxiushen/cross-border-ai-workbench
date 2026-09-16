import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction, evalCondition } from '../types';

/**
 * branch action —— 条件分支。根据 expr 求值返回 'true' 或 'false'，下游 edge 配合 `when` 字段路由。
 *
 * params:
 *   expr: string  例 "{{upstream.product_research.outputs.count}} > 10"
 *
 * outputs:
 *   value: boolean
 *   branch: 'true' | 'false'
 */
@Injectable()
export class BranchAction implements WorkflowAction {
  type = 'branch' as const;
  description = '条件分支：求值 expr，下游 edge 用 when 字段决定走哪条';
  paramsSchema = {
    expr: { type: 'string', required: true, description: 'boolean 表达式，可含 {{path}}' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const v = evalCondition(String(params.expr ?? 'true'), ctx);
    return {
      outputs: { value: v, branch: v ? 'true' : 'false' },
      summary: `expr → ${v}`,
    };
  }
}
