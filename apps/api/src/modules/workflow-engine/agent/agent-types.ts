/**
 * Agentic 子系统的共享类型与小工具。
 *
 * 这一层把"会推理、会用工具、会自我修正"的 agent 能力做成可编排的 DAG 节点。
 * 与 batch 2 的 llm_* 节点(单次结构化调用)不同,这里是**多步**的:
 *   - agent_loop:  ReAct 循环 —— 思考→选工具→执行→观察→再思考,直到完成或耗尽预算
 *   - plan:        把目标拆成有序子任务
 *   - llm_route:   语义路由 —— 在多条候选路径里选最合适的一条
 *   - reflect:     自我批判 + 修订
 *
 * 设计原则:
 *   1. 工具调用走已注册的 WorkflowAction(复用 batch 1-3 的全部能力),不另起炉灶。
 *   2. 每一步都有可观测的 trace(thought/action/observation),写进 step_run 便于回放调试。
 *   3. 严格预算控制(maxSteps / 单工具超时 / 观察截断),避免 agent 失控烧 token。
 */

/** 暴露给 agent 的单个工具规格(由已注册 action 的 paramsSchema 投影而来) */
export interface ToolSpec {
  /** 工具名 = WorkflowNodeType,agent 用它来点名调用 */
  name: string;
  /** 给 LLM 看的能力描述 */
  description: string;
  /** 参数说明:字段名 → {type, required, description} */
  params: Record<string, { type: string; required?: boolean; description?: string }>;
}

/** ReAct 单步轨迹:一次"思考 + 行动 + 观察" */
export interface AgentStep {
  /** 第几步(从 1 起) */
  index: number;
  /** agent 的思考 */
  thought: string;
  /** 调用的工具名(finish 步为 null) */
  tool: string | null;
  /** 工具输入(已解析的对象) */
  toolInput: Record<string, any> | null;
  /** 工具返回的观察(已字符串化 + 截断) */
  observation: string;
  /** 该步是否出错(工具抛错 / 未知工具 / 输入非法) */
  error?: boolean;
  /** 毫秒耗时 */
  durationMs?: number;
}

/** agent 终止原因 */
export type AgentStopReason = 'final' | 'max_steps' | 'no_tools' | 'error';

/** agent 完整运行结果 */
export interface AgentTrace {
  /** 最终答案 */
  answer: string;
  /** 走过的步骤 */
  steps: AgentStep[];
  /** 实际用了几步(含 finish) */
  stepCount: number;
  /** 终止原因 */
  stopReason: AgentStopReason;
  /** 调过的工具名(去重,按首次调用顺序) */
  toolsUsed: string[];
}

/**
 * 容错 JSON 解析 —— agent 把工具输入写成 JSON 字符串,LLM 偶尔会:
 *   - 用 ```json 包裹
 *   - 加尾随逗号 / 单引号
 *   - 干脆给个非 JSON 的自然语言
 * 这里尽量抢救;实在不行返回 fallback(默认空对象),让 agent 下一步自我修正而不是整个炸掉。
 */
export function safeParseJson<T = any>(raw: unknown, fallback: T = {} as T): T {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw as T; // 已经是对象
  let s = String(raw).trim();
  if (s === '') return fallback;
  // 剥 ```json ... ``` 或 ``` ... ``` 围栏
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  // 取第一个 { 到最后一个 }(去掉前后多余自然语言)
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  try {
    return JSON.parse(s) as T;
  } catch {
    // 抢救常见错误:单引号 → 双引号、去掉尾随逗号
    try {
      const repaired = s
        .replace(/'/g, '"')
        .replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(repaired) as T;
    } catch {
      return fallback;
    }
  }
}

/** 把任意值压成简短的可读字符串(用于 observation / scratchpad 展示),超长截断 */
export function stringifyCompact(value: any, maxLen = 800): string {
  let s: string;
  if (value == null) s = String(value);
  else if (typeof value === 'string') s = value;
  else {
    try {
      s = JSON.stringify(value);
    } catch {
      s = String(value);
    }
  }
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + `…(+${s.length - maxLen} chars)`;
}

/** 去重并保序 */
export function uniqueInOrder(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    if (!seen.has(it)) {
      seen.add(it);
      out.push(it);
    }
  }
  return out;
}
