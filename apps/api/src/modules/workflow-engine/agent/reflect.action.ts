import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { workflowModelContext } from '../model-context';
import { ReflectSchema, buildReflectSystem, buildReflectUser } from './prompts';

/**
 * reflect —— 自我反思 / Reflexion 节点。
 *
 * 对一段内容做批判性审查并产出修订版,输出 {critique, changed, revised, issues}。
 *
 * 典型用法(generate → reflect → 用 revised 替换原稿,可配 loop_until 反复打磨):
 *   loop_until.condition = "{{reflect.outputs.changed}} == false"  // 直到无需再改
 * 与 critic 的区别:critic 只**评分**(judge),reflect 还**给出改写**(actor 自我修正),
 * 两者常组合成 actor-critic 闭环。
 */
@Injectable()
export class ReflectAction implements WorkflowAction {
  type = 'reflect' as const;
  description = '自我反思:审查 content 并产出修订版,返回 {critique, changed, revised, issues}';
  avgDurationSec = 5;
  paramsSchema = {
    content: { type: 'string', required: true, description: '待反思/修订的内容' },
    goal: { type: 'string', required: false, description: '内容原本要达成的目标(用于对齐审查)' },
    rubric: { type: 'string', required: false, description: '审查标准' },
    model: { type: 'string', required: false, description: 'haiku|sonnet|opus,默认 sonnet' },
  };

  constructor(private readonly structured: StructuredOutputService) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const content = String(params.content ?? '');
    if (!content.trim()) throw new Error('reflect: content 不能为空');

    const r = await this.structured.completeZod({
      model: pickModel(params.model),
      system: buildReflectSystem(),
      user: buildReflectUser({ content, goal: params.goal, rubric: params.rubric }),
      schema: ReflectSchema,
      maxRetries: 1,
      reasonTag: 'wf_reflect',
      ...workflowModelContext(params, ctx),
    });
    if (!r.ok) throw new Error(`reflect 失败: ${r.error}`);

    return {
      outputs: {
        critique: r.data.critique,
        changed: r.data.changed,
        revised: r.data.revised,
        issues: r.data.issues,
      },
      summary: r.data.changed ? `修订 (${r.data.issues.length} 处问题)` : '无需修改',
    };
  }
}

function pickModel(m: any): 'haiku' | 'sonnet' | 'opus' {
  const s = String(m ?? 'sonnet');
  return s === 'haiku' || s === 'opus' ? s : 'sonnet';
}
