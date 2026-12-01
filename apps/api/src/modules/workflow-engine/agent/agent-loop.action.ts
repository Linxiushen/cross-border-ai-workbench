import { Injectable } from '@nestjs/common';
import { runAgentLoop, type HarnessStep } from '../../agent/harness/agent-loop';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { StructuredOutputService } from '../../structured/structured-output.service';
import { workflowModelContext } from '../model-context';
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
import { AgentStopReason, AgentTrace } from './agent-types';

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
    connectionId: { type: 'string', required: false, description: '租户模型网关连接，默认继承工作流配置' },
    modelId: { type: 'string', required: false, description: '该连接提供的模型 ID' },
    allowDangerous: { type: 'boolean', required: false, description: '是否允许副作用工具(发邮件/HTTP 等)' },
  };

  constructor(
    private readonly structured: StructuredOutputService,
    private readonly dispatcher: ToolDispatcherService,
  ) {}

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    ctx.signal?.throwIfAborted();
    const route = workflowModelContext(params, ctx);
    ctx = { ...ctx, modelConnectionId: route.connectionId, modelId: route.modelId };
    const goal = String(params.goal ?? '').trim();
    if (!goal) throw new Error('agent_loop: goal 不能为空');
    if (params.tools !== undefined && (!Array.isArray(params.tools) || !params.tools.every((tool: unknown) => typeof tool === 'string'))) {
      throw new Error('agent_loop: tools 必须是工具名数组');
    }

    const model = pickModel(params.model);
    const maxSteps = clampInt(params.maxSteps, 6, 1, 12);
    const tools = buildCatalog(
      this.dispatcher,
      params.tools,
      { allowDangerous: params.allowDangerous === true },
    );
    const toolIndex = indexCatalog(tools);
    const scratch = new Scratchpad();
    const dispatchedTools = new Set<string>();
    let creditsCharged = 0;

    const system = buildReactSystem({ role: params.role, toolCount: tools.length });
    let stopReason: AgentStopReason = 'max_steps';
    let answer = '';

    const decide = async (): Promise<HarnessStep<string>> => {
      const decision = await this.structured.completeZod({
        model,
        system,
        user: buildReactUser({ goal, tools, scratchpad: scratch, context: params.context }),
        schema: ReactDecisionSchema,
        maxRetries: 1,
        reasonTag: 'wf_agent_loop',
        ...route,
      });
      ctx.signal?.throwIfAborted();
      if (!decision.ok) throw new Error(`agent_loop 推理失败: ${decision.error}`);

      const d = decision.data;

      // ── 决定收尾 ──
      if (d.action === 'finish' || (!d.tool && d.answer)) {
        // finish 步也记进轨迹(无工具),便于回放
        scratch.push({ thought: d.thought, tool: null, toolInput: null, observation: '(finish)' });
        return { kind: 'finish', value: String(d.answer ?? '').trim() || '(agent 未给出明确答案)' };
      }

      // ── 决定用工具 ──
      const toolName = String(d.tool ?? '').trim();

      if (!toolName) {
        scratch.push({ thought: d.thought, tool: null, toolInput: null, observation: '未指定 tool,请选一个工具或 finish', error: true });
        return { kind: 'continue' };
      }
      if (!toolIndex.has(toolName)) {
        scratch.push({
          thought: d.thought,
          tool: toolName,
          toolInput: null,
          observation: `工具 '${toolName}' 不在可用清单中。可用: ${tools.map((t) => t.name).join(', ') || '(无)'}`,
          error: true,
        });
        return { kind: 'continue' };
      }
      const toolInput = parseToolInput(d.tool_input_json);
      if (!toolInput) {
        scratch.push({ thought: d.thought, tool: toolName, toolInput: null, observation: '请提供 JSON 对象，模型连接和身份由工作流配置', error: true });
        return { kind: 'continue' };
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
        return { kind: 'continue' };
      }

      // 真正执行工具
      return {
        kind: 'tools',
        execute: async () => {
          const started = Date.now();
          const trace = { thought: d.thought, tool: toolName, toolInput };
          dispatchedTools.add(toolName);
          try {
            const result = await this.dispatcher.dispatch(toolName, toolInput, { ...ctx, nodeId: `${ctx.nodeId}:${toolName}` });
            const credits = result.creditsCharged;
            if (typeof credits === 'number' && Number.isFinite(credits) && credits > 0) creditsCharged += credits;
            const observation = result.summary ? { summary: result.summary, ...result.outputs } : result.outputs;
            scratch.push({ ...trace, observation, durationMs: Date.now() - started });
          } catch (error) {
            ctx.signal?.throwIfAborted();
            const observation = error instanceof Error ? error.message : String(error);
            scratch.push({ ...trace, observation, error: true, durationMs: Date.now() - started });
          }
        },
      };
    };
    const run = await runAgentLoop({
      maxSteps, signal: ctx.signal, step: decide,
      onEvent: (event) => {
        if (event.type === 'step_started') {
          ctx.emit?.({ phase: 'agent_step', ratio: event.step / maxSteps, detail: `第 ${event.step + 1}/${maxSteps} 步` });
        }
      },
    });

    // ── 预算耗尽仍未 finish → 强制收尾 ──
    if (run.kind === 'finished') {
      stopReason = 'final';
      answer = run.value;
    } else {
      ctx.signal?.throwIfAborted();
      const forced = await this.structured.completeZod({
        model,
        system: '你是一个总结器,基于已有信息给出最佳最终答案。',
        user: buildForceFinishUser({ goal, scratchpad: scratch }),
        schema: ForceFinishSchema,
        maxRetries: 0,
        reasonTag: 'wf_agent_loop_finish',
        ...route,
      });
      ctx.signal?.throwIfAborted();
      answer = forced.ok ? forced.data.answer : '(已达最大步数,且无法生成总结)';
      stopReason = tools.length === 0 ? 'no_tools' : 'max_steps';
    }

    const trace: AgentTrace = {
      answer,
      steps: scratch.export(),
      stepCount: scratch.length,
      stopReason,
      toolsUsed: Array.from(dispatchedTools),
    };
    return {
      outputs: { ...trace },
      creditsCharged,
      summary: `agent ${scratch.length} 步 (${stopReason}), 用了 ${trace.toolsUsed.length} 个工具`,
    };
  }
}

const protectedInputKeys = new Set(['model', 'modelId', 'connectionId', 'modelConnectionId', 'tenantId', 'userId']);

function parseToolInput(raw?: string | null): Record<string, any> | undefined {
  // Accept JSON objects only. Bad arguments are a recoverable model observation.
  try {
    const input: unknown = JSON.parse(raw ?? '{}');
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    if (Object.keys(input).some((key) => protectedInputKeys.has(key))) return;
    return input as Record<string, any>;
  } catch {
    return;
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
