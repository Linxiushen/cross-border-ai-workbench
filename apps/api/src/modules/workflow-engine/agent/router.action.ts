import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { workflowModelContext } from '../model-context';
import { RouteSchema, buildRouteSystem, buildRouteUser } from './prompts';

/**
 * llm_route —— 语义路由节点。
 *
 * 给一段输入文本 + 一组候选路由(每个带描述),LLM 选最合适的一条。
 * 输出 outputs.branch = 选中的路由名,因此下游 edge 可直接写:
 *   when: "{{node.outputs.branch}} == 'refund'"
 * 实现"按意图分流"的智能分支(比 switch 的硬匹配更聪明)。
 *
 * 与 batch 2 的 llm_classify 区别:classify 偏"打标签",route 偏"决定走哪条工作流分支",
 * 且产出 branch 字段直接对接 edge.when —— 是为分支编排量身定做的。
 */
@Injectable()
export class RouterAction implements WorkflowAction {
  type = 'llm_route' as const;
  description = '语义路由:按输入意图从候选路由里选一条,输出 {branch, route, confidence, reason}';
  avgDurationSec = 3;
  paramsSchema = {
    input: { type: 'string', required: true, description: '待路由的输入文本' },
    routes: { type: 'array', required: true, description: '[{name, description}] 候选路由' },
    model: { type: 'string', required: false, description: 'haiku|sonnet|opus,默认 sonnet' },
  };

  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const routes: Array<{ name: string; description?: string }> = (Array.isArray(params.routes) ? params.routes : [])
      .map((r: any) => (typeof r === 'string' ? { name: r } : { name: String(r?.name ?? ''), description: r?.description }))
      .filter((r: any) => r.name);
    if (routes.length === 0) throw new Error('llm_route: routes 不能为空');
    const names = routes.map((r) => r.name);

    const r = await this.structured.completeZod({
      model: pickModel(params.model),
      system: buildRouteSystem(),
      user: buildRouteUser({ input: String(params.input ?? ''), routes }),
      schema: RouteSchema,
      maxRetries: 1,
      reasonTag: 'wf_llm_route',
      ...workflowModelContext(params, ctx),
    });
    if (!r.ok) throw new Error(`llm_route 失败: ${r.error}`);

    // 规整:模型若返回不在清单里的路由,取包含匹配或第一条
    let route = r.data.route;
    if (!names.includes(route)) {
      route = names.find((n) => route.includes(n) || n.includes(route)) ?? names[0];
    }
    return {
      outputs: { branch: route, route, confidence: r.data.confidence, reason: r.data.reason },
      summary: `→ ${route} (${r.data.confidence})`,
    };
  }
}

function pickModel(m: any): 'haiku' | 'sonnet' | 'opus' {
  const s = String(m ?? 'sonnet');
  return s === 'haiku' || s === 'opus' ? s : 'sonnet';
}
