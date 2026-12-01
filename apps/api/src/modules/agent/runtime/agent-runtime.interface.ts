import { Observable } from 'rxjs';
import { AgentEvent } from '../../../mcp/mcp.types';
import type { HarnessObserver } from '../harness/lifecycle';

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
  sourceId?: string;
  attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }>;
}

export interface AgentContextEvidence {
  kind: 'task' | 'attachment' | 'image' | 'history' | 'memory' | 'scratchpad';
  text: string;
  /** Server-built task intent for tool relevance only. Never grants permissions. */
  routingHint?: string;
}

export interface AgentTurnRequest {
  conversationId: string;
  /** Internal durable execution fence; never accepted from the public DTO. */
  agentRunId?: string;
  assertRunActive?: () => Promise<void>;
  tenantId: string;
  userId: string;
  history: AgentMessage[];
  contextEvidence?: AgentContextEvidence[];
  historyTruncated?: boolean;
  systemPrompt?: string;
  maxSteps?: number;
  connectionId?: string;
  modelId?: string;
  profileId?: string;
  skillKeys?: string[];
  /** Internal inherited grants. Never accepted from the public DTO. */
  allowedToolNames?: string[];
  delegationDepth?: number;
  /** Standalone skill JSON calls cannot display live approval controls. */
  interactiveApprovals?: boolean;
  /** Host-owned telemetry hook. Provider and client input cannot supply it. */
  onHarnessEvent?: HarnessObserver;
  signal?: AbortSignal;
}

/** Recheck after approval and immediately before starting each tool call. */
export async function assertAgentRunActive(req: Pick<AgentTurnRequest, 'agentRunId' | 'assertRunActive' | 'signal'>): Promise<void> {
  req.signal?.throwIfAborted();
  if (!req.agentRunId || !req.assertRunActive) throw new Error('agent_run_not_active');
  try { await req.assertRunActive(); }
  catch (error) {
    if ((error as Error)?.message === 'agent_run_not_active') throw error;
    throw new Error('agent_run_state_unavailable', { cause: error });
  }
  req.signal?.throwIfAborted();
}

/**
 * Agent runtime 抽象。所有具体实现（Mock / Anthropic / OpenAI）都遵循此接口。
 *
 * 设计原则:
 * - 流式：返回 RxJS Observable<AgentEvent>，前端用 SSE 消费
 * - Stateless：每次调用发送有预算的历史投影，原始记录独立保存
 * - 工具调用：通过 MCPRegistry 解耦
 * - Multi-agent: 内部可以是 Planner/Executor/Evaluator 多 agent 编排
 */
export interface AgentRuntime {
  readonly name: string;
  converse(req: AgentTurnRequest): Observable<AgentEvent>;
}

export const AGENT_RUNTIME = Symbol('AGENT_RUNTIME');
