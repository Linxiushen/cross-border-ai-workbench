/**
 * Workflow engine 类型定义。
 *
 * Workflow 是一个 DAG（有向无环图），由 nodes + edges 组成：
 *   - nodes: 每个节点是一次 action（http_request / agent_converse / image_generate / 等）
 *   - edges: 有向边，from 完成后 to 才能开始
 *   - inputs: 启动时的全局参数
 *
 * 执行模型: BFS 层级并行 —— 一层里 dependsOn 都满足的节点全部并行起跑。
 * 失败重试: 单节点最多 retries 次（exponential backoff）。整 run 一旦有一个节点彻底失败就 fail-fast。
 *
 * 节点间数据流: 通过 `params` 里的 `{{<node_id>.<path>}}` 模板字符串引用上游 outputs。
 * 例: { params: { url: "{{step_1.outputs.url}}" } }
 */

import { buildScope, interpolateDeep, evalBoolean } from './expr';

export type WorkflowNodeType =
  | 'manual_input'        // 不执行，仅占位让用户在 run 时填参数
  | 'http_request'        // 外部 HTTP 调用
  | 'agent_converse'      // 起一段 Agent 对话
  | 'image_generate'      // 调 image_generate MCP tool
  | 'listing_generate'    // 调 listing_generate MCP tool
  | 'knowledge_search'    // RAG 检索
  | 'memory_save'         // 写 user_memory
  | 'email_send'          // 通过 AlertService 发邮件
  | 'webhook_emit'        // emit 内部 webhook 事件
  | 'sleep'               // 等待 N 秒
  | 'branch'              // 条件分支（基于上游 output）
  | 'switch'              // 多路分支：按表达式值匹配 case 路由
  | 'filter'              // 按谓词表达式过滤数组（item 作用域）
  | 'map_expr'            // 用表达式对数组逐项映射
  | 'aggregate'           // 聚合：count/sum/avg/min/max/group_by/stats
  | 'set_vars'            // 计算命名变量（表达式）供下游引用
  | 'template'            // 渲染字符串模板（拼 prompt/消息）
  | 'assert'              // 断言：条件为假则节点失败（工作流内护栏）
  | 'loop_until'          // 有界循环：反复跑子动作直到条件满足或达上限（agentic 自我精炼）
  | 'llm_classify'        // LLM 分类：把文本归入给定类别之一
  | 'llm_extract'         // LLM 抽取：按字段规格抽出结构化数据
  | 'llm_score'           // LLM 打分：按 rubric 给 0..1 分
  | 'llm_generate'        // LLM 自由生成（system+user → text）
  | 'critic'              // LLM-as-judge 审查：{pass, score, issues}
  | 'summarize'           // LLM 摘要
  | 'agent_loop'          // ReAct 自主 agent：多步思考-用工具-观察直到完成
  | 'plan'                // 任务规划：把目标拆成有序步骤
  | 'llm_route'           // 语义路由：按意图选分支(输出 branch)
  | 'reflect'             // 自我反思/Reflexion：审查并产出修订版
  | 'parallel_map'        // 对 list 并行 fan-out 同一子节点
  | 'transform'           // 纯函数 jq-like 转换数据
  | 'amazon_sync_orders'  // 触发 Amazon 订单同步
  | 'amazon_sync_inventory'
  | 'amazon_pull_report'
  | 'keyword_reverse_asin' // 关键词情报: 反查 ASIN 上的关键词并聚类
  | 'review_mine'          // VOC 评论挖掘 pipeline
  | 'ppc_autopilot_tick'   // PPC 自动驾驶单 goal tick
  | 'opportunity_scan'     // 选品机会扫描
  | 'profit_rollup'        // 利润快照 rollup
  | 'listing_audit'        // Listing COSMO/Rufus 审计
  // ── Stream A: durability / composition ──
  | 'try_catch'            // 把子图包裹在 try/catch 区域,捕获错误并路由到 catch 分支
  | 'throw'                // 主动抛出一个 typed error,可被外层 try_catch 捕获
  | 'call_workflow'        // 启动一个子 workflow run,等待返回 outputs(同步语义)
  | 'wait_event'           // 等待外部 event 信号(创建 wait token,run 进入 waiting 状态)
  | 'noop';

/**
 * Per-node retry policy (Stream A).
 *
 * Old `retries: number` still works (legacy shorthand); when `retryPolicy` is set
 * it wins and provides typed-error filtering, jitter and ceiling.
 *
 * `retryOn` — list of error CODES (see retry/errors.ts) that ARE eligible for retry.
 *   When empty/undefined all errors except `non_retryable` are retried.
 * `retryUnless` — denylist; takes precedence over retryOn.
 */
export interface RetryPolicy {
  maxAttempts?: number;        // 含首次,默认 1
  backoff?: 'fixed' | 'exponential' | 'none';
  baseDelayMs?: number;        // 默认 1000
  maxDelayMs?: number;         // 默认 30000
  jitterMs?: number;           // 默认 0
  retryOn?: string[];          // 错误 code allowlist
  retryUnless?: string[];      // 错误 code denylist
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  /** UI 显示标签 */
  label?: string;
  /** 节点参数（可含 {{...}} 模板） */
  params: Record<string, any>;
  /** 单节点失败重试次数（不含首次），默认 0 —— legacy 形式 */
  retries?: number;
  /** 完整重试策略；优先于 retries */
  retryPolicy?: RetryPolicy;
  /** 该节点失败时整个 workflow 是否继续；false = fail-fast (默认) */
  continueOnError?: boolean;
  /** 超时秒数，默认 60 */
  timeoutSec?: number;
  /**
   * Stream A — 若该节点属于一个 try_catch 区域,记录这条作用域 ID;
   * 失败时 executor 把 control 跳到对应 catch 节点而不是 fail-fast.
   */
  tryScope?: string;
  /**
   * Stream A — 若节点失败应在 DLQ 留底,设为 true;默认 false.
   * 仅在节点彻底失败(超过 maxAttempts)且 continueOnError=false 时入队.
   */
  deadLetter?: boolean;
}

export interface WorkflowEdge {
  from: string;
  to: string;
  /** 可选 guard 表达式，仅当为 true 时这条边生效（用于 branch 节点） */
  when?: string;
}

export interface WorkflowDefinition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  /** Default tenant-owned LLM route; nodes may override it explicitly. */
  modelConnection?: { connectionId: string; modelId?: string };
  /** 起始输入字段 schema（运行时由 inputs 覆盖） */
  inputs?: Record<string, { type: string; required?: boolean; default?: any; description?: string }>;
}

/**
 * Action 接口 —— 每种 WorkflowNodeType 对应一个 implementation.
 * 注册在 ActionRegistry，executor 按 node.type 找对应 action 调用 execute().
 */
export interface ActionContext {
  tenantId: string;
  userId: string;
  runId: string;
  nodeId: string;
  /** 上游节点的 outputs map: nodeId → outputs */
  upstream: Record<string, any>;
  /** 整个 run 的初始 inputs */
  runInputs: Record<string, any>;
  /** Attempt deadline / inherited cancellation. Forward to every external call. */
  signal?: AbortSignal;
  modelConnectionId?: string;
  modelId?: string;
  /** 用于推进度 / 子日志 */
  emit?: (event: { phase: string; ratio?: number; detail?: string }) => void;
  /**
   * Stream A — 当前执行节点的完整定义(call_workflow / wait_event / throw 等需要原始 params)
   * 由 executor 注入。
   */
  node?: WorkflowNode;
  /**
   * Stream A — 由 executor 注入的服务句柄,actions 不直接 import 避免循环依赖.
   * controlServices.executor / controlServices.signalBus / controlServices.prisma 等.
   */
  services?: ControlServices;
}

/**
 * Loose-typed service bag injected by executor for actions that need control-plane access
 * (call_workflow needs executor; wait_event needs signal-bus + prisma). Kept as `any` to
 * avoid cyclic imports between actions and the executor module.
 */
export type ControlServices = Record<string, any>;

export interface ActionResult {
  outputs: Record<string, any>;
  /** 节点自报开销（信用点；executor 仅记录） */
  creditsCharged?: number;
  /** 给 UI 显示的简短 summary */
  summary?: string;
}

export interface WorkflowAction {
  type: WorkflowNodeType;
  /** 描述 + 参数 schema，admin / UI 用来渲染 builder */
  description: string;
  paramsSchema: Record<string, { type: string; required?: boolean; description?: string }>;
  /** 平均耗时秒，UI 估算 / scheduler 排程用 */
  avgDurationSec?: number;
  execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult>;
}

// ═══════════ Executor 内部 ═══════════

export interface ExecutionPlan {
  layers: string[][];  // 每个 layer 内的节点可并行，layer 间串行
  byId: Map<string, WorkflowNode>;
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
}

/** 拓扑排序 + 分层。环检测会抛错 */
export function planExecution(def: WorkflowDefinition): ExecutionPlan {
  const byId = new Map<string, WorkflowNode>();
  for (const n of def.nodes) byId.set(n.id, n);

  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const n of def.nodes) {
    parents.set(n.id, []);
    children.set(n.id, []);
  }
  for (const e of def.edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) {
      throw new Error(`edge references unknown node: ${e.from} → ${e.to}`);
    }
    parents.get(e.to)!.push(e.from);
    children.get(e.from)!.push(e.to);
  }

  // Kahn 算法分层
  const layers: string[][] = [];
  const remaining = new Set(def.nodes.map((n) => n.id));
  const indegree = new Map<string, number>();
  for (const id of remaining) indegree.set(id, parents.get(id)!.length);

  while (remaining.size > 0) {
    const layer: string[] = [];
    for (const id of remaining) {
      if ((indegree.get(id) ?? 0) === 0) layer.push(id);
    }
    if (layer.length === 0) {
      throw new Error(`workflow has a cycle; remaining nodes: ${Array.from(remaining).join(',')}`);
    }
    layers.push(layer);
    for (const id of layer) {
      remaining.delete(id);
      for (const ch of children.get(id) ?? []) {
        indegree.set(ch, (indegree.get(ch) ?? 0) - 1);
      }
    }
  }

  return { layers, byId, parents, children };
}

/**
 * 解析 params 里的 {{<nodeId>.<path>}} 模板，从 upstream + runInputs 取值。
 * 支持嵌套字段访问: {{step_1.outputs.items.0.name}}
 *
 * 不支持复杂表达式（要复杂逻辑用 transform 节点）；保持简单避免引入注入风险。
 */
export function resolveTemplate(value: any, ctx: ActionContext): any {
  return interpolateDeep(value, buildScope({ upstream: ctx.upstream, runInputs: ctx.runInputs }));
}

/**
 * 求值 boolean 表达式（用于 edge.when / branch）—— 走安全表达式引擎，无 eval。
 * 兼容两种写法:
 *   新: "r.outputs.count > 10 && contains(r.outputs.text, 'x')"
 *   旧: "{{r.outputs.count}} > 10"  → 自动把 {{expr}} 规范成 (expr)
 */
export function evalCondition(expr: string | undefined, ctx: ActionContext): boolean {
  if (!expr) return true;
  const normalized = expr.replace(/\{\{([^}]+)\}\}/g, '($1)');
  return evalBoolean(normalized, buildScope({ upstream: ctx.upstream, runInputs: ctx.runInputs }));
}
