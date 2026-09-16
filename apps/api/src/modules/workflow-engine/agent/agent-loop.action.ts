import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { ToolDispatcherService } from './tool-dispatcher.service';
import { buildCatalog, indexCatalog, missingRequiredParams } from './tool-catalog';
import { Scratchpad } from './scratchpad';
import {
  ReactDecisionSchema,
  ForceFinishSchema,
  buildReactSystem,
  buildReactUser,
  buildForceFinishUser,
} from './prompts';
import { AgentStopReason, AgentTrace, safeParseJson } from './agent-types';

/**
 * agent_loop —— ReAct 风格的自主 agent 节点(本批次的核心)。
 *
 * 给定一个 goal + 一组允许使用的工具(白名单),agent 会:
 *   思考 → 选一个工具并执行 → 观察结果 → 再思考 …… 直到给出最终答案或耗尽步数预算。
 *
 * 与 batch 2 的 llm_* 单次节点的本质区别:**多步、带工具、带记忆、能自我纠错**。
 * 这让一个工作流节点就能完成"调研某产品竞品 → 检索知识库 → 综合给出选品建议"这类
 * 需要多轮工具调用的复合任务,而不必把每一步都画进 DAG。
 *
 * 安全/成本护栏:
 *   - 工具白名单(params.tools),默认排除发邮件/外部 HTTP 等副作用工具。
 *   - maxSteps 硬上限(≤ 12),每步一次 LLM 调用 + 至多一次工具调用。
 *   - 观察截断 + scratchpad 预算裁剪,避免 context 爆炸。
 *   - 未知工具名 / 缺必填参数 → 作为 [ERROR] 观察喂回给 agent 让它改,而不是直接失败。
 */
@Injectable()
export class AgentLoopAction implements WorkflowAction {
  type = 'agent_loop' as const;
  description = 'ReAct 自主 agent:给定目标与可用工具,多步思考-行动-观察直到完成';
  avgDurationSec = 20;
  paramsSchema = {
    goal: { type: 'string', required: true, description: 'agent 要达成的目标' },
    tools: { type: 'array', required: false, description: '允许使用的工具名白名单(默认安全只读集)' },
    role: { type: 'string', required: false, description: 'agent 角色设定' },
    context: { type: 'string', required: false, description: '额外背景信息' },
    maxSteps: { type: 'number', required: false, description: '最大步数,默认 6,上限 12' },
    model: { type: 'string', required: false, description: 'haiku|sonnet|opus,默认 sonnet' },
    allowDangerous: { type: 'boolean', required: false, description: '是否允许副作用工具(发邮件/HTTP 等)' },
  };

  constructor(
    private readonly structured: StructuredOutputService,
    private readonly dispatcher: ToolDispatcherService,
  ) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const goal = String(params.goal ?? '').trim();
    if (!goal) throw new Error('agent_loop: goal 不能为空');

    const model = pickModel(params.model);
    const maxSteps = clampInt(params.maxSteps, 6, 1, 12);
    const tools = buildCatalog(
      this.dispatcher,
      Array.isArray(params.tools) ? params.tools.map(String) : undefined,
      { allowDangerous: Boolean(params.allowDangerous) },
    );
    const toolIndex = indexCatalog(tools);
    const scratch = new Scratchpad();

    const system = buildReactSystem({ role: params.role, toolCount: tools.length });
    let stopReason: AgentStopReason = 'max_steps';
    let answer = '';

    for (let step = 0; step < maxSteps; step++) {
      ctx.emit?.({ phase: 'agent_step', ratio: step / maxSteps, detail: `第 ${step + 1}/${maxSteps} 步` });

      const decision = await this.structured.completeZod({
        model,
        system,
        user: buildReactUser({ goal, tools, scratchpad: scratch, context: params.context }),
        schema: ReactDecisionSchema,
        maxRetries: 1,
        reasonTag: 'wf_agent_loop',
        tenantId: ctx.tenantId,
        userId: ctx.userId,
      });
      if (!decision.ok) throw new Error(`agent_loop 推理失败: ${decision.error}`);

      const d = decision.data;

      // ── 决定收尾 ──
      if (d.action === 'finish' || (!d.tool && d.answer)) {
        answer = String(d.answer ?? '').trim() || '(agent 未给出明确答案)';
        // finish 步也记进轨迹(无工具),便于回放
        scratch.push({ thought: d.thought, tool: null, toolInput: null, observation: '(finish)' });
        stopReason = 'final';
        break;
      }

      // ── 决定用工具 ──
      const toolName = String(d.tool ?? '').trim();
      const toolInput = safeParseJson<Record<string, any>>(d.tool_input_json, {});

      if (!toolName) {
        scratch.push({ thought: d.thought, tool: null, toolInput: null, observation: '未指定 tool,请选一个工具或 finish', error: true });
        continue;
      }
      if (!toolIndex.has(toolName)) {
        scratch.push({
          thought: d.thought,
          tool: toolName,
          toolInput,
          observation: `工具 '${toolName}' 不在可用清单中。可用: ${tools.map((t) => t.name).join(', ') || '(无)'}`,
          error: true,
        });
        continue;
      }
      const missing = missingRequiredParams(toolIndex.get(toolName), toolInput);
      if (missing.length > 0) {
        scratch.push({
          thought: d.thought,
          tool: toolName,
          toolInput,
          observation: `缺少必填参数: ${missing.join(', ')}`,
          error: true,
        });
        continue;
      }

      // 真正执行工具
      const t0 = Date.now();
      try {
        const r = await this.dispatcher.dispatch(toolName, toolInput, { ...ctx, nodeId: `${ctx.nodeId}:${toolName}` });
        scratch.push({
          thought: d.thought,
          tool: toolName,
          toolInput,
          observation: r.summary ? { summary: r.summary, ...r.outputs } : r.outputs,
          durationMs: Date.now() - t0,
        });
      } catch (e: any) {
        scratch.push({
          thought: d.thought,
          tool: toolName,
          toolInput,
          observation: e?.message ?? String(e),
          error: true,
          durationMs: Date.now() - t0,
        });
      }
    }

    // ── 预算耗尽仍未 finish → 强制收尾 ──
    if (stopReason !== 'final') {
      const forced = await this.structured.completeZod({
        model,
        system: '你是一个总结器,基于已有信息给出最佳最终答案。',
        user: buildForceFinishUser({ goal, scratchpad: scratch }),
        schema: ForceFinishSchema,
        maxRetries: 0,
        reasonTag: 'wf_agent_loop_finish',
        tenantId: ctx.tenantId,
        userId: ctx.userId,
      });
      answer = forced.ok ? forced.data.answer : '(已达最大步数,且无法生成总结)';
      stopReason = tools.length === 0 ? 'no_tools' : 'max_steps';
    }

    const trace: AgentTrace = {
      answer,
      steps: scratch.export(),
      stepCount: scratch.length,
      stopReason,
      toolsUsed: scratch.toolsUsed(),
    };
    return {
      outputs: { ...trace },
      summary: `agent ${scratch.length} 步 (${stopReason}), 用了 ${trace.toolsUsed.length} 个工具`,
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
