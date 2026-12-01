/**
 * MCP (Model Context Protocol) — Tool abstraction layer.
 *
 * 设计原则:
 * - 每个能力（image_gen / listing_gen / keyword_mining ...）都是一个 MCPTool
 * - LLM 看到的工具 schema 由 toolDefinition() 提供
 * - 真实执行由 execute() 完成
 * - 未来切换到 remote MCP server 只需要把同一 tool 接口暴露成 stdio / streamable-http
 *
 * 参考: https://modelcontextprotocol.io/specification
 */

export interface MCPToolContext {
  tenantId: string;
  userId: string;
  conversationId?: string;
  /** Inherited only from a server-owned Agent execution. */
  agentRunId?: string;
  assertRunActive?: () => Promise<void>;
  signal?: AbortSignal;
  modelConnectionId?: string;
  modelId?: string;
  /** 累计积分预扣 */
  trackCreditUsage?: (amount: number, reason: string) => Promise<void>;
  /** 用于工具内部 emit 进度事件给前端流 */
  emit?: (event: AgentEvent) => void;
}

export interface MCPToolInputSchema {
  type: 'object';
  properties: Record<string, any>;
  required?: string[];
}

export interface MCPToolDefinition {
  name: string;
  description: string;
  input_schema: MCPToolInputSchema;
  /** 平均耗时（秒），用于编排器决策是否并行/异步 */
  avgDurationSec?: number;
  /** 估算积分，UI 提示和预算检查用 */
  estimateCredits?: (input: any) => number;
  /** 是否需要用户确认（needsApproval pattern from AI SDK 6） */
  requiresApproval?: boolean;
  /**
   * 工具推荐的模型档位 —— ModelRouter 把这个当 baseline，再结合 user prompt 复杂度做最终决策。
   *   haiku  — 简单查找 / 短文本 / 摘要
   *   sonnet — 分析 / 创意 / 中等推理
   *   opus   — 多步推理 / 全流程 / 复杂规划
   */
  preferredTier?: 'haiku' | 'sonnet' | 'opus';
  /** 估算复杂度（独立于 tier，提供给 router 做组合判断） */
  complexity?: 'low' | 'medium' | 'high';
  /**
   * 结果缓存策略 —— 仅对确定性工具（同 input 一定同 output）有用。
   *   { ttlSeconds: 3600 } —— 启用 1h 缓存
   *   不设 —— 不缓存（默认）
   *
   * 注意:
   *   - 任何写库 / 副作用工具（memory_save / image_generate）绝对不能加
   *   - 时间敏感工具 (库存预测 / 实时价格) 应该用短 TTL（≤ 5 min）
   */
  cache?: { ttlSeconds: number };
  /**
   * 工具链 hint —— 该工具完成后 *通常* 会接着调用的工具名。
   * Runtime 把这个列表加到下一个 LLM turn 的 system prompt 作为软提示，帮 Claude 更早决定下一步。
   *   例: product_research → ['review_summary', 'keyword_mining']
   *
   * 注意是 *hint* 不是强制：Claude 仍然可以选择别的工具。
   */
  likelyFollowedBy?: string[];
}

/**
 * Provenance tag attached to every tool result so the LLM (and UI) can tell
 * what kind of data it's looking at:
 *
 *   real          — live data from a sourced integration (SP-API, real provider).
 *                   Cite freely; include `freshness` for transparency.
 *   cached_real   — previously-fetched real data served from cache. Cite with
 *                   cache note + freshness.
 *   seeded_demo   — fixture / demo data shipped with the platform so empty
 *                   tenants can still see screens. Must be flagged as demo;
 *                   never summarize as "market truth".
 *   synthetic     — programmatically synthesized placeholders (Math.random,
 *                   hash-based stubs). Must be flagged as fake;
 *                   never used as a basis for decisions.
 *   estimated     — derived by LLM inference or heuristic over real-but-thin
 *                   inputs (e.g. cluster-level CPC estimate). Prefix numbers
 *                   with "~" and append "(estimate; basis: …)".
 *   mixed         — output is a blend of the above (e.g. real catalog + LLM
 *                   estimates). `breakdown` field SHOULD detail each piece.
 *   unknown       — the tool did not declare its source. Data is unverified;
 *                   execution success alone does not establish authenticity.
 */
export type ProvenanceSource =
  | 'real'
  | 'cached_real'
  | 'seeded_demo'
  | 'synthetic'
  | 'estimated'
  | 'mixed'
  | 'unknown';

export interface ProvenanceTag {
  source: ProvenanceSource;
  /** ISO8601 of the underlying data's acquisition/computation, when known. Never infer from execution/cache time. */
  freshness?: string;
  /** Tool's self-reported certainty (0..1). For 'estimated' this is the LLM/heuristic confidence. */
  confidence?: number;
  /**
   * Short human-readable reason. REQUIRED for 'synthetic' (e.g. "fallback: SP-API not configured"),
   * 'estimated' (e.g. "LLM-inferred from cluster sample"), and 'seeded_demo' (e.g.
   * "tenant demo seed; bind Amazon account for real data").
   */
  note?: string;
  /**
   * For 'mixed' results, optional breakdown of each piece (path → provenance source).
   * Helps the LLM cite different fields with different confidence levels.
   */
  breakdown?: Record<string, ProvenanceSource>;
}

export interface MCPToolResult {
  /** 给 LLM 看的结构化输出 */
  output: Record<string, any>;
  /** 给用户看的可视化产物（URL / id 等） */
  artifacts?: Array<{ kind: 'image' | 'video' | 'text' | 'json'; url?: string; id?: string; text?: string }>;
  /** 实际消耗的积分 */
  creditsCharged?: number;
  /**
   * 数据来源标签 —— 让 LLM 和 UI 区分真实 / 缓存 / 演示 / 合成 / 估算数据。
   * 缺省时 dispatcher 会按 'unknown' 处理；成功执行不能证明数据来源真实。
   * 任何用 Math.random / hash-based synth 的工具必须显式声明 source:'synthetic'。
   */
  provenance?: ProvenanceTag;
}

export interface MCPTool {
  readonly definition: MCPToolDefinition;
  execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult>;
}

/** Agent runtime → 前端的 SSE 事件类型（参考 Anthropic streaming + Vercel AI SDK 6） */
export type AgentEvent =
  | { type: 'context_window'; estimatedInputTokens: number; inputLimitTokens: number; omittedTurns: number; historyTruncated?: boolean; compactedToolResults: number; omittedEvidence: number }
  | { type: 'model_resolved'; connectionId: string; connectionName: string; modelId: string; protocol: string }
  | { type: 'model_usage'; connectionId: string; modelId: string; tokensIn: number; tokensOut: number; costKnown: false }
  | { type: 'message_start'; messageId: string }
  | { type: 'thinking_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'plan'; mode?: 'append'; steps: Array<{ id: string; tool: string; dependsOn?: string[]; intent?: string }> }
  | { type: 'plan_step_status'; stepId: string; status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'; toolUseId?: string; durationMs?: number }
  | { type: 'tool_use_start'; toolUseId: string; stepId?: string; name: string; partialInput?: any }
  | { type: 'tool_use_input_delta'; toolUseId: string; partialJson: string }
  | { type: 'tool_use_input_complete'; toolUseId: string; input: any }
  | { type: 'tool_progress'; toolUseId: string; phase: string; ratio?: number; detail?: string }
  /**
   * 浏览器自动化实时画面帧 —— browser_* 工具每做一个动作就推一帧给前端"直播"。
   * `image` 是缩放压缩后的 jpeg data URL,**只给前端看,绝不回灌给模型**(不进上下文)。
   */
  | { type: 'browser_frame'; sessionId: string; url: string; title: string; action: string; image: string }
  | { type: 'tool_approval_request'; toolUseId: string; toolName: string; input: any; approvalId: string; reason?: string; expiresAt?: string }
  | { type: 'tool_result'; toolUseId: string; output: any; artifacts?: any[]; durationMs: number; cacheHit?: boolean; provenance?: ProvenanceTag }
  | { type: 'tool_error'; toolUseId: string; error: string }
  | { type: 'credit_used'; amount: number; balance: number }
  /**
   * 计费埋点：assistant turn 结束后，按 token 消耗扣的真实 credit 数 + 扣完后的余额。
   * 前端的 balance widget 收到这个事件就直接覆盖，不需要再 GET /billing/balance。
   *   credits      —— 本 turn 扣的 credit 数（>= 0；mock runtime 走固定 1 credit/turn）
   *   balanceAfter —— 扣完之后的 credit_ledger.balanceAfter
   *   tokensIn / tokensOut —— 触发本次扣费的 LLM token 用量（mock runtime 不填）
   *   featureCode  —— 'agent_call_qwen'（Qwen 路径）或 'agent_call_mock'
   */
  | {
      type: 'billing_charged';
      credits: number;
      balanceAfter: number;
      tokensIn?: number;
      tokensOut?: number;
      featureCode: string;
    }
  | { type: 'message_complete'; messageId: string; stopReason: 'end_turn' | 'tool_use' | 'max_steps' | 'error' | 'rejected' }
  /**
   * Low-grounding warning：assistant 回复里出现的具体数字 / ASIN 似乎没有出现在
   * 任何上游 tool_result 里。前端应据此显示 banner 提醒用户谨慎参考。
   *
   *   messageId     —— 被判定为 low-grounding 的 assistant 消息
   *   score         —— 0..1，越低越不可信
   *   unsupported   —— 抽样列出几个未在 tool_result 中找到的 token（数字 / ASIN）
   *   retried       —— runtime 是否已经自动触发了一次 grounding-retry
   */
  | {
      type: 'low_grounding';
      messageId: string;
      score: number;
      unsupported: string[];
      retried: boolean;
    }
  /**
   * 内部 critic / grounding 触发了一次"静默重答" —— 通知前端：丢弃当前这条 assistant
   * 已经流式出来的草稿，紧接着会重新流式输出修正后的最终答案。前端据此清空当前 turn 的
   * 文本并显示一个轻量的"校对中"指示，避免把"草稿 + 评分 + 重做"全堆给用户看。
   */
  | { type: 'message_revise'; reason: 'reflexion' | 'grounding'; score?: number }
  /**
   * Agentic 闭环：一轮回答结束后,基于结果给出 2-4 个"下一步"建议。前端渲染成可点击的 chip,
   * 点一下就把 prompt 作为下一条消息发出去 —— 把单轮问答变成自驱动的连续闭环。
   */
  | { type: 'suggestions'; messageId: string; items: Array<{ label: string; prompt: string }> }
  | { type: 'done'; conversationId: string };
