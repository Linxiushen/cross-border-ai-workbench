import { z } from 'zod';
import { ToolSpec } from './agent-types';
import { formatCatalog } from './tool-catalog';
import { Scratchpad } from './scratchpad';

/**
 * Agent 的 prompt 工程 + 结构化输出 schema 集中在这里。
 *
 * 所有 LLM 决策都走 StructuredOutputService.completeZod —— 强制 schema-valid JSON,
 * 比"请用 JSON 回答"可靠得多(见 structured-output.service 注释)。
 *
 * Prompt 设计取舍:
 *   - 中文 system(产品面向中文跨境卖家),但保留英文术语(tool/observation)避免歧义。
 *   - 明确"一次只做一件事":要么调一个工具,要么给最终答案,不能既调又答。
 *   - 反复强调工具名必须**逐字**来自清单,降低幻觉工具名的概率。
 */

// ─────────────────────────── ReAct agent_loop ───────────────────────────

/** agent 每一步的决策 schema */
export const ReactDecisionSchema = z.object({
  /** 简短推理:基于已知信息,下一步该干嘛 */
  thought: z.string(),
  /** use_tool=调一个工具继续; finish=已有足够信息,给最终答案 */
  action: z.enum(['use_tool', 'finish']),
  /** action=use_tool 时:逐字来自工具清单的工具名 */
  tool: z.string().nullable().optional(),
  /** action=use_tool 时:该工具的输入参数,JSON 对象的字符串形式 */
  tool_input_json: z.string().nullable().optional(),
  /** action=finish 时:面向用户的最终答案 */
  answer: z.string().nullable().optional(),
});
export type ReactDecision = z.infer<typeof ReactDecisionSchema>;

/** 预算耗尽时,强制收尾的 schema */
export const ForceFinishSchema = z.object({
  answer: z.string(),
});

export function buildReactSystem(opts: { role?: string; toolCount: number }): string {
  const role = opts.role?.trim() || '一个严谨、目标导向的跨境电商运营 AI agent';
  return [
    `你是${role}。`,
    `你以 ReAct 方式工作:观察现状 → 思考 → 选择**一个** action 推进目标,循环往复直到能给出最终答案。`,
    ``,
    `每一轮你必须二选一:`,
    `  1. action="use_tool":再调用一个工具收集信息或执行操作。`,
    `     - tool 必须是工具清单里**逐字**出现的名字,不要编造。`,
    `     - tool_input_json 必须是合法 JSON 对象字符串,键为该工具的参数名。`,
    `  2. action="finish":你已掌握足够信息,在 answer 里给出完整、可执行的最终答案。`,
    ``,
    `原则:`,
    `  - 不要重复调用同样参数的同一工具;若某工具返回错误([ERROR]),换思路或换工具。`,
    `  - 能直接回答就尽早 finish,不要为了用工具而用工具(${opts.toolCount} 个工具可用)。`,
    `  - thought 要简短具体,说明"为什么这一步"。`,
  ].join('\n');
}

export function buildReactUser(opts: {
  goal: string;
  tools: ToolSpec[];
  scratchpad: Scratchpad;
  context?: string;
}): string {
  const parts = [
    `# 目标`,
    opts.goal,
  ];
  if (opts.context && opts.context.trim()) {
    parts.push(``, `# 背景信息`, opts.context.trim());
  }
  parts.push(
    ``,
    `# 可用工具`,
    formatCatalog(opts.tools),
    ``,
    `# 已有行动轨迹`,
    opts.scratchpad.render(),
    ``,
    `# 现在轮到你`,
    `给出本步的 thought,以及 use_tool(带 tool + tool_input_json)或 finish(带 answer)。`,
  );
  return parts.join('\n');
}

export function buildForceFinishUser(opts: { goal: string; scratchpad: Scratchpad }): string {
  return [
    `# 目标`,
    opts.goal,
    ``,
    `# 已有行动轨迹`,
    opts.scratchpad.render(),
    ``,
    `# 指令`,
    `已达到最大步数预算,不能再调用工具。请基于上面已经收集到的信息,给出你能给的**最佳最终答案**(answer)。`,
    `若信息不足,也要明确说明已知什么、还缺什么。`,
  ].join('\n');
}

// ─────────────────────────── plan ───────────────────────────

export const PlanSchema = z.object({
  rationale: z.string(),
  steps: z
    .array(
      z.object({
        title: z.string(),
        detail: z.string(),
        /** 建议用哪个工具/能力来完成(可空) */
        suggested_tool: z.string().nullable().optional(),
      }),
    )
    .min(1),
});
export type Plan = z.infer<typeof PlanSchema>;

export function buildPlanSystem(): string {
  return [
    `你是一个任务规划器。把用户目标拆解成一份**有序、可执行**的步骤计划。`,
    `要求:`,
    `  - 每步聚焦一个清晰子目标,粒度适中(不要太碎也不要太粗)。`,
    `  - 步骤之间有合理的先后依赖。`,
    `  - 给出整体 rationale 解释拆解思路。`,
  ].join('\n');
}

export function buildPlanUser(opts: { goal: string; maxSteps: number; tools?: ToolSpec[]; context?: string }): string {
  const parts = [`# 目标`, opts.goal, ``, `# 约束`, `最多 ${opts.maxSteps} 步。`];
  if (opts.tools && opts.tools.length > 0) {
    parts.push(``, `# 可用能力(可在 suggested_tool 里引用)`, formatCatalog(opts.tools));
  }
  if (opts.context && opts.context.trim()) {
    parts.push(``, `# 背景`, opts.context.trim());
  }
  return parts.join('\n');
}

// ─────────────────────────── llm_route ───────────────────────────

export const RouteSchema = z.object({
  route: z.string(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
});
export type RouteDecision = z.infer<typeof RouteSchema>;

export function buildRouteSystem(): string {
  return [
    `你是一个语义路由器。根据输入内容,从给定候选路由中选**最合适的一个**。`,
    `route 必须逐字等于某个候选路由名。给出置信度(0~1)与简短理由。`,
  ].join('\n');
}

export function buildRouteUser(opts: {
  input: string;
  routes: Array<{ name: string; description?: string }>;
}): string {
  const routeDoc = opts.routes
    .map((r) => `- ${r.name}${r.description ? ': ' + r.description : ''}`)
    .join('\n');
  return [`# 候选路由`, routeDoc, ``, `# 待路由的输入`, `"""${opts.input}"""`].join('\n');
}

// ─────────────────────────── reflect ───────────────────────────

export const ReflectSchema = z.object({
  critique: z.string(),
  /** 是否做了实质修改 */
  changed: z.boolean(),
  /** 修订后的内容(没改则等于原文) */
  revised: z.string(),
  /** 发现的问题点 */
  issues: z.array(z.string()),
});
export type Reflection = z.infer<typeof ReflectSchema>;

export function buildReflectSystem(): string {
  return [
    `你是一个自我反思器(reflexion)。对给定内容做批判性审查,然后给出修订版。`,
    `先在 critique 里指出问题(逻辑/事实/合规/表达),issues 列出问题点;`,
    `再产出 revised(改进后的完整内容)。若确实无需修改,changed=false 且 revised 原样返回。`,
  ].join('\n');
}

export function buildReflectUser(opts: { content: string; goal?: string; rubric?: string }): string {
  const parts: string[] = [];
  if (opts.goal && opts.goal.trim()) parts.push(`# 原始目标`, opts.goal.trim(), ``);
  if (opts.rubric && opts.rubric.trim()) parts.push(`# 审查标准`, opts.rubric.trim(), ``);
  parts.push(`# 待审查内容`, `"""${opts.content}"""`);
  return parts.join('\n');
}
