import { Observable } from 'rxjs';
import { AgentEvent } from '../../../mcp/mcp.types';

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>;
}

export interface AgentTurnRequest {
  conversationId: string;
  tenantId: string;
  userId: string;
  history: AgentMessage[];
  systemPrompt?: string;
  maxSteps?: number;
}

/**
 * Agent runtime 抽象。所有具体实现（Mock / Anthropic / OpenAI）都遵循此接口。
 *
 * 设计原则:
 * - 流式：返回 RxJS Observable<AgentEvent>，前端用 SSE 消费
 * - Stateless：每轮重发完整 history（参考 Anthropic Messages API）
 * - 工具调用：通过 MCPRegistry 解耦
 * - Multi-agent: 内部可以是 Planner/Executor/Evaluator 多 agent 编排
 */
export interface AgentRuntime {
  readonly name: string;
  converse(req: AgentTurnRequest): Observable<AgentEvent>;
}

export const AGENT_RUNTIME = Symbol('AGENT_RUNTIME');
