import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable } from 'rxjs';
import { GatewayAgentRuntime } from './gateway-agent.runtime';
import { AgentTurnRequest } from './agent-runtime.interface';
import { AgentEvent } from '../../../mcp/mcp.types';
import { ApprovalService } from './approval.service';
import { DEFAULT_GATEWAY_SYSTEM } from './gateway-system';
import { AgentContextWindow, CONTEXT_TRUST_RULE, estimateContextText, estimateGatewayMessage } from './context-window';
import { gatewayAssistantMessage, GatewayMessage } from './gateway-llm.transport';
import { resolveAgentSelection } from '../../agent-capabilities/agent-profiles';
import { HarnessBudget } from '../harness/budget';

const target = { id: 'connection-1', name: 'Selected gateway', protocol: 'openai_chat_completions' as const, baseUrl: 'https://gateway.example.com/v1', modelId: 'model-a' };
const turn: AgentTurnRequest = { conversationId: 'conversation-1', tenantId: 'tenant-1', userId: 'user-1', agentRunId: 'run-1', assertRunActive: async () => {}, history: [{ role: 'user', content: 'Do the task' }], connectionId: target.id, modelId: target.modelId };
const completion = (toolCalls: any[] = []) => ({ text: toolCalls.length ? '' : 'Done', toolCalls, tokensIn: 10, tokensOut: 3, truncated: false });
const collect = (events: Observable<AgentEvent>) => new Promise<AgentEvent[]>((resolve, reject) => {
  const result: AgentEvent[] = [];
  events.subscribe({ next: (event) => result.push(event), error: reject, complete: () => resolve(result) });
});

describe('GatewayAgentRuntime', () => {
  let gateway: any;
  let transport: any;
  let registry: any;
  let dispatcher: any;
  let dynamic: any;
  let approval: any;
  let pruner: any;
  let runtime: GatewayAgentRuntime;
  let tool: any;
  beforeEach(() => {
    tool = { definition: { name: 'web_search', description: 'Lookup', input_schema: { type: 'object', properties: {} } }, execute: vi.fn().mockResolvedValue({ output: { fact: 42 } }) };
    gateway = { resolve: vi.fn().mockResolvedValue(target) };
    transport = { complete: vi.fn().mockImplementation(async (_target, _system, _messages, _tools, _signal, onText) => { onText('Done'); return completion(); }) };
    registry = { list: vi.fn(() => [tool.definition]), get: vi.fn(() => tool) };
    dispatcher = { dispatch: vi.fn(async (_tool, _input, _ctx, execute) => execute()), toLLMPayload: vi.fn((result) => JSON.stringify(result.output)) };
    dynamic = { toolsFor: vi.fn().mockResolvedValue([]) };
    approval = { createPending: vi.fn().mockResolvedValue({ approvalId: 'approval-1' }), waitFor: vi.fn().mockResolvedValue({ status: 'approved' }) };
    pruner = { selectRelevant: vi.fn(async (_prompt, definitions) => definitions) };
    runtime = new GatewayAgentRuntime(gateway, transport, registry, dispatcher, dynamic, approval, pruner);
  });

  it('resolves the explicit connection/model and emits actual usage without invented cost', async () => {
    const events = await collect(runtime.converse(turn));
    expect(gateway.resolve).toHaveBeenCalledWith(turn.tenantId, target.id, target.modelId);
    expect(events[0]).toMatchObject({ type: 'model_resolved', connectionId: target.id, modelId: target.modelId });
    expect(events).toContainEqual({ type: 'model_usage', connectionId: target.id, modelId: target.modelId, tokensIn: 10, tokensOut: 3, costKnown: false });
    expect(events.at(-1)).toEqual({ type: 'done', conversationId: turn.conversationId });
  });

  it('keeps the real default prompt compact without advertising tools outside this turn', async () => {
    registry.list.mockReturnValue([]);
    await collect(runtime.converse(turn));
    const system = transport.complete.mock.calls[0][1];
    expect(system).toBe(DEFAULT_GATEWAY_SYSTEM + '\n\n' + resolveAgentSelection().instructions + '\n\n当前使用用户明确选择的模型网关。只调用本次提供的工具。图片与媒体工具使用各自的独立服务配置。\n' + CONTEXT_TRUST_RULE);
    // Guard the actual provider payload against reintroducing the old 8k-char
    // catalogue, duplicated translations or unconditional capability claims.
    expect(DEFAULT_GATEWAY_SYSTEM.length).toBeLessThanOrEqual(1800);
    expect(estimateContextText(system)).toBeLessThanOrEqual(2200);
    expect(system).not.toMatch(/web_search|ssh_run|选品门槛|Data Trust Protocol/);
    expect(transport.complete.mock.calls[0][3]).toEqual([]);
  });

  it('preserves request prompt overrides, selected guidance and the reference-data trust rule', async () => {
    const override = '只审阅本次用户提供的成本表，使用英文回复。';
    await collect(runtime.converse({ ...turn, systemPrompt: override, profileId: 'analysis', skillKeys: ['unit-economics'] }));
    const system = transport.complete.mock.calls[0][1];
    const selection = resolveAgentSelection('analysis', ['unit-economics']);
    expect(system.startsWith(override + '\n\n' + selection.instructions)).toBe(true);
    expect(system).not.toContain(DEFAULT_GATEWAY_SYSTEM);
    expect(system.endsWith(CONTEXT_TRUST_RULE)).toBe(true);
    expect(transport.complete.mock.calls[0][3]).toEqual([]);
  });

  it('fails the selected connection without falling back to any other provider', async () => {
    gateway.resolve.mockRejectedValue(new Error('Selected connection is disabled'));
    await expect(collect(runtime.converse(turn))).rejects.toThrow(/disabled/);
    expect(transport.complete).not.toHaveBeenCalled();
    expect(gateway.resolve).toHaveBeenCalledTimes(1);
  });

  it('starts target resolution and tool inventory reads together before requesting the model', async () => {
    let resolveTarget!: (value: typeof target) => void;
    let resolveTools!: (value: any[]) => void;
    gateway.resolve.mockReturnValue(new Promise((resolve) => { resolveTarget = resolve; }));
    dynamic.toolsFor.mockReturnValue(new Promise((resolve) => { resolveTools = resolve; }));
    const pending = collect(runtime.converse(turn));
    expect(gateway.resolve).toHaveBeenCalledOnce();
    expect(dynamic.toolsFor).toHaveBeenCalledExactlyOnceWith(turn.tenantId);
    expect(transport.complete).not.toHaveBeenCalled();
    resolveTools([]);
    expect(transport.complete).not.toHaveBeenCalled();
    resolveTarget(target);
    await pending;
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('does not start preparation for a request that was already cancelled', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const error = vi.fn();
    const subscription = runtime.converse({ ...turn, signal: ctrl.signal }).subscribe({ error });
    await Promise.resolve();
    subscription.unsubscribe();
    expect(gateway.resolve).not.toHaveBeenCalled();
    expect(dynamic.toolsFor).not.toHaveBeenCalled();
    expect(transport.complete).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledExactlyOnceWith(ctrl.signal.reason);
    expect(subscription.closed).toBe(true);
  });

  it('exposes request-scoped delegation tools for profiles permitted to coordinate', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent' }, { ...tool.definition, name: 'multi_agent_panel' }]);
    await collect(runtime.converse(turn));
    const exposed = transport.complete.mock.calls[0][3].map((definition: any) => definition.name);
    expect(exposed).toContain('web_search');
    expect(exposed).toContain('spawn_subagent');
    expect(exposed).toContain('multi_agent_panel');
  });

  it('enforces an internal calculator allowlist against model-requested writes, generation, delegation and external tools', async () => {
    const names = ['breakeven_acos', 'memory_save', 'image_generate', 'spawn_subagent'];
    registry.list.mockReturnValue(names.map((name) => ({ ...tool.definition, name })));
    const remote = { ...tool, definition: { ...tool.definition, name: 'mcp_remote_write' } };
    dynamic.toolsFor.mockResolvedValue([remote]);
    transport.complete.mockReset().mockResolvedValueOnce(completion([...names.slice(1), remote.definition.name].map((name, i) => ({ id: `unsafe-${i}`, name, arguments: '{}' })))).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, allowedToolNames: ['breakeven_acos'], interactiveApprovals: false }));
    expect(transport.complete.mock.calls[0][3].map((t: any) => t.name)).toEqual(['breakeven_acos']);
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
    expect(tool.execute).not.toHaveBeenCalled();
    expect(approval.createPending).not.toHaveBeenCalled();
    expect(events.filter((e) => e.type === 'tool_error')).toHaveLength(4);
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', stopReason: 'error' }));
  });

  it('sends tool results into the next selected-model turn with inherited context', async () => {
    const onHarnessEvent = vi.fn();
    let messagesOnSecondTurn: any[] = [];
    transport.complete.mockReset().mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{"query":"test"}' }]))
      .mockImplementationOnce(async (_target, _system, messages) => { messagesOnSecondTurn = structuredClone(messages); return completion(); });
    const events = await collect(runtime.converse({ ...turn, onHarnessEvent }));
    expect(onHarnessEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'run_started', 'step_started', 'step_finished', 'tools_started', 'tools_finished',
      'step_started', 'step_finished', 'run_finished',
    ]);
    expect(tool.execute).toHaveBeenCalledWith({ query: 'test' }, expect.objectContaining({ tenantId: turn.tenantId, modelConnectionId: target.id, modelId: target.modelId, signal: expect.any(AbortSignal) }));
    expect(messagesOnSecondTurn.at(-1)).toEqual({ role: 'tool', toolCallId: 'tool-1', content: '{"data":{"fact":42}}' });
    expect(events.filter((event) => event.type === 'model_usage')).toHaveLength(2);
    expect(events.some((event) => event.type === 'tool_result')).toBe(true);
    expect(transport.complete.mock.calls.every((call: any[]) => call[0] === target)).toBe(true);
  });

  it('keeps the current request and original Responses items while shrinking the model view of a large tool result', async () => {
    gateway.resolve.mockResolvedValue({ ...target, protocol: 'openai_responses' });
    const call = { id: 'call-2', itemId: 'fc-2', name: 'web_search', arguments: '{}' };
    const protocolItems = [{ type: 'reasoning', id: 'reason-1', encrypted_content: 'opaque' },
      { type: 'function_call', id: call.itemId, call_id: call.id, name: call.name, arguments: call.arguments }];
    const raw = { body: '商品明细和价格'.repeat(20_000) };
    tool.execute.mockResolvedValue({ output: raw, provenance: { source: 'synthetic' }, artifacts: [{ id: 'artifact-17', kind: 'report' }] });
    transport.complete.mockResolvedValueOnce({ ...completion([call]), responsesOutput: protocolItems }).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, history: [
      { role: 'user', content: '旧资料'.repeat(12_000) }, { role: 'assistant', content: 'stale-answer' }, ...turn.history,
    ], contextEvidence: [{ kind: 'task', text: 'SKU: CURRENT-123' }] }));
    expect(transport.complete.mock.calls[0][2]).toEqual([expect.objectContaining({ content: expect.stringContaining('SKU: CURRENT-123') })]);
    const second = transport.complete.mock.calls[1][2];
    expect(second[0].content).toMatch(/Do the task$/);
    expect(second[1].responsesOutput).toEqual(protocolItems);
    expect(second[2]).toMatchObject({ role: 'tool', toolCallId: call.id });
    expect(JSON.parse(second[2].content)).toMatchObject({ provenance: { source: 'synthetic' }, data: {
      truncated: true, artifactRefs: [{ id: 'artifact-17', kind: 'report' }],
    } });
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', output: raw }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'context_window', omittedTurns: 1, compactedToolResults: 1 }));
  });

  it('does not call the selected provider when the required task itself exceeds the context budget', async () => {
    const consumed = vi.spyOn(HarnessBudget.prototype, 'tryConsume');
    try {
      await expect(collect(runtime.converse({ ...turn, contextEvidence: [{ kind: 'task', text: '关键规格'.repeat(30_000) }] })))
        .rejects.toThrow(/超过模型上下文预算/);
      expect(consumed).not.toHaveBeenCalled();
      expect(transport.complete).not.toHaveBeenCalled();
      expect(tool.execute).not.toHaveBeenCalled();
    } finally { consumed.mockRestore(); }
  });

  it.each(['openai_responses', 'anthropic_messages'] as const)('does not execute a tool when opaque %s state makes a valid result impossible', async (protocol) => {
    gateway.resolve.mockResolvedValue({ ...target, protocol });
    transport.complete.mockResolvedValueOnce({ ...completion([{ id: 'call-9', name: 'web_search', arguments: '{}' }]),
      ...(protocol === 'openai_responses' ? { responsesOutput: [{ type: 'reasoning', id: 'reason-9', encrypted_content: 'A'.repeat(180_000) }] }
        : { anthropicOutput: [{ type: 'thinking', thinking: 'A'.repeat(180_000), signature: 'opaque-signature' }, { type: 'tool_use', id: 'call-9', name: 'web_search', input: {} }] }),
    });
    await expect(collect(runtime.converse(turn))).rejects.toThrow(/超过模型上下文预算/);
    expect(transport.complete).toHaveBeenCalledOnce();
    expect(tool.execute).not.toHaveBeenCalled();
    expect(approval.createPending).not.toHaveBeenCalled();
  });

  it.each([1, 3, 16])('reserves a bounded result for all %s tool calls before executing them near the input ceiling', async (count) => {
    const calls = Array.from({ length: count }, (_, i) => ({ id: `call-${i}`, name: 'web_search', arguments: '{}' }));
    const answer = completion(calls);
    const system = 'policy\n\n' + resolveAgentSelection().instructions + '\n\n当前使用用户明确选择的模型网关。只调用本次提供的工具。图片与媒体工具使用各自的独立服务配置。\n' + CONTEXT_TRUST_RULE;
    const window = new AgentContextWindow<GatewayMessage>(turn.history, (message) => ({ role: message.role, content: message.content }), estimateGatewayMessage);
    window.active.push(gatewayAssistantMessage(answer), ...calls.map((call): GatewayMessage => ({ role: 'tool', toolCallId: call.id, content: '{}' })));
    const baseline = window.prepare({ modelId: target.modelId, system, tools: [tool.definition], activeOnly: true }).plan.estimatedInputTokens;
    gateway.resolve.mockResolvedValue({ ...target, capabilities: { maxInputTokens: baseline + count * 640 } });
    const output = { evidence: 'verified value '.repeat(8000) };
    tool.execute.mockResolvedValue({ output, provenance: { source: 'real', note: 'provider evidence' } });
    let replay: GatewayMessage[] = [];
    transport.complete.mockReset().mockResolvedValueOnce(answer).mockImplementationOnce(async (_target, _system, messages) => { replay = structuredClone(messages); return completion(); });
    const events = await collect(runtime.converse({ ...turn, systemPrompt: 'policy' }));
    expect(tool.execute).toHaveBeenCalledTimes(count);
    expect(transport.complete).toHaveBeenCalledTimes(2);
    expect(replay.filter((message) => message.role === 'tool')).toHaveLength(count);
    for (const result of replay.filter((message) => message.role === 'tool')) {
      expect(JSON.parse(result.content)).toMatchObject({ data: { truncated: true }, provenance: { source: 'real' } });
    }
    expect(events.filter((event) => event.type === 'tool_result').every((event) => event.output === output)).toBe(true);
    expect(events.at(-1)?.type).toBe('done');
  });

  it('refuses before approval or execution when even a useful minimal result envelope cannot fit', async () => {
    tool.definition.requiresApproval = true;
    const calls = [{ id: 'call-1', name: 'web_search', arguments: '{}' }];
    const answer = completion(calls);
    const system = 'policy\n\n' + resolveAgentSelection().instructions + '\n\n当前使用用户明确选择的模型网关。只调用本次提供的工具。图片与媒体工具使用各自的独立服务配置。\n' + CONTEXT_TRUST_RULE;
    const window = new AgentContextWindow<GatewayMessage>(turn.history, (message) => ({ role: message.role, content: message.content }), estimateGatewayMessage);
    window.active.push(gatewayAssistantMessage(answer), { role: 'tool', toolCallId: 'call-1', content: '{}' });
    const baseline = window.prepare({ modelId: target.modelId, system, tools: [tool.definition], activeOnly: true }).plan.estimatedInputTokens;
    gateway.resolve.mockResolvedValue({ ...target, capabilities: { maxInputTokens: baseline + 100 } });
    transport.complete.mockResolvedValueOnce(answer).mockResolvedValueOnce(completion());
    await expect(collect(runtime.converse({ ...turn, systemPrompt: 'policy' }))).rejects.toThrow(/超过模型上下文预算/);
    expect(tool.execute).not.toHaveBeenCalled();
    expect(approval.createPending).not.toHaveBeenCalled();
  });

  it('never executes a tool omitted from the exposed tool set', async () => {
    pruner.selectRelevant.mockResolvedValue([]);
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }])).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse(turn));
    expect(tool.execute).not.toHaveBeenCalled();
    expect(registry.get).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: 'tool_error', toolUseId: 'tool-1', error: '模型请求了本轮未提供的工具' });
  });

  it('executes a hard Skill dependency even when the semantic pruner selects nothing', async () => {
    tool.definition = { ...tool.definition, name: 'data_file_analyze' };
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'image_generate' }]);
    pruner.selectRelevant.mockResolvedValue([]);
    transport.complete.mockResolvedValueOnce(completion([{ id: 'data-1', name: 'data_file_analyze', arguments: '{}' }])).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, profileId: 'analysis', skillKeys: ['data-audit'] }));
    expect(transport.complete.mock.calls[0][3].map((definition: any) => definition.name)).toEqual(['data_file_analyze']);
    expect(tool.execute).toHaveBeenCalledOnce();
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'data-1' }));
  });

  it('keeps all permitted Skill alternatives ahead of optional external tools under the limit', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'browser_snapshot' }, { ...tool.definition, name: 'image_generate' }]);
    dynamic.toolsFor.mockResolvedValue(Array.from({ length: 70 }, (_, index) => ({
      definition: { ...tool.definition, name: `mcp_optional_${index}` }, execute: vi.fn(),
    })));
    pruner.selectRelevant.mockResolvedValue([]);
    await collect(runtime.converse({ ...turn, profileId: 'research', skillKeys: ['evidence-research'] }));
    const names = transport.complete.mock.calls[0][3].map((definition: any) => definition.name);
    expect(names).toHaveLength(64);
    expect(names.slice(0, 2)).toEqual(['web_search', 'browser_snapshot']);
    expect(names).not.toContain('image_generate');
  });

  it('does not restore a Skill dependency removed by inherited tool grants', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'browser_snapshot' }]);
    pruner.selectRelevant.mockResolvedValue([]);
    await collect(runtime.converse({ ...turn, profileId: 'research', skillKeys: ['evidence-research'], allowedToolNames: ['browser_snapshot'] }));
    expect(transport.complete.mock.calls[0][3].map((definition: any) => definition.name)).toEqual(['browser_snapshot']);
  });

  it('resolves tenant dynamic tools and executes their implementation', async () => {
    const external = { definition: { ...tool.definition, name: 'mcp_external_lookup' }, execute: vi.fn().mockResolvedValue({ output: { remote: true } }) };
    dynamic.toolsFor.mockResolvedValue([external]);
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: external.definition.name, arguments: '{}' }])).mockResolvedValueOnce(completion());
    await collect(runtime.converse(turn));
    expect(dynamic.toolsFor).toHaveBeenCalledWith(turn.tenantId);
    expect(external.execute).toHaveBeenCalledOnce();
    expect(tool.execute).not.toHaveBeenCalled();
  });

  it('requires approval and does not execute rejected tools', async () => {
    tool.definition.requiresApproval = true;
    approval.waitFor.mockResolvedValue({ status: 'rejected' });
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }])).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse(turn));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_approval_request', approvalId: 'approval-1' }));
    expect(approval.waitFor).toHaveBeenCalledWith('approval-1', undefined, expect.any(AbortSignal), turn.agentRunId);
    expect(tool.execute).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: 'tool_error', toolUseId: 'tool-1', error: '用户已拒绝该工具调用' });
  });

  it('executes a protected tool only after approval succeeds', async () => {
    tool.definition.requiresApproval = true;
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }])).mockResolvedValueOnce(completion());
    await collect(runtime.converse(turn));
    expect(approval.createPending).toHaveBeenCalledWith(expect.objectContaining({ tenantId: turn.tenantId, userId: turn.userId, toolName: 'web_search', toolUseId: 'tool-1' }));
    expect(tool.execute).toHaveBeenCalledOnce();
  });

  it('keeps approved tool side effects in model order while setup reads are concurrent', async () => {
    tool.definition.requiresApproval = true;
    let finishFirst!: (value: any) => void;
    tool.execute.mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }));
    transport.complete.mockResolvedValueOnce(completion([
      { id: 'first', name: 'web_search', arguments: '{"order":1}' },
      { id: 'second', name: 'web_search', arguments: '{"order":2}' },
    ])).mockResolvedValueOnce(completion());
    const pending = collect(runtime.converse(turn));
    await vi.waitFor(() => expect(tool.execute).toHaveBeenCalledOnce());
    expect(approval.createPending).toHaveBeenCalledOnce();
    expect(tool.execute.mock.calls[0][0]).toEqual({ order: 1 });
    finishFirst({ output: { first: true } });
    await pending;
    expect(approval.createPending).toHaveBeenCalledTimes(2);
    expect(tool.execute.mock.calls[1][0]).toEqual({ order: 2 });
  });

  it('propagates unsubscribe cancellation while waiting for approval', async () => {
    tool.definition.requiresApproval = true;
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]));
    let waitingSignal: AbortSignal | undefined;
    approval.waitFor.mockImplementation((_id, _timeout, signal) => new Promise((_resolve, reject) => {
      waitingSignal = signal;
      signal.addEventListener('abort', () => reject(new Error('approval_cancelled')), { once: true });
    }));
    const events: AgentEvent[] = [];
    const sub = runtime.converse(turn).subscribe({ next: (event) => events.push(event) });
    await vi.waitFor(() => expect(waitingSignal).toBeDefined());
    sub.unsubscribe();
    expect(waitingSignal!.aborted).toBe(true);
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('expires a real pending approval when the client unsubscribes', async () => {
    tool.definition.requiresApproval = true;
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]));
    const approvalDb: any = {
      $queryRaw: vi.fn(async (query: any) => query.strings.join('').includes('clock_timestamp') ? [{ now: new Date() }] : [{ activeRunId: turn.agentRunId, activeRunLeaseUntil: new Date(Date.now() + 60_000) }]),
      agentRunLease: { findFirst: vi.fn().mockResolvedValue({ id: turn.agentRunId }) },
      toolApprovalRequest: { create: vi.fn().mockResolvedValue({ id: 'pending-approval' }), findUnique: vi.fn().mockResolvedValue({ id: 'pending-approval', tenantId: turn.tenantId, userId: turn.userId, conversationId: turn.conversationId, agentRunId: turn.agentRunId, status: 'pending', expiresAt: new Date(Date.now() + 300_000) }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    approvalDb.$transaction = async (operation: any) => operation(approvalDb);
    const actualApproval = new ApprovalService(approvalDb as any);
    runtime = new GatewayAgentRuntime(gateway, transport, registry, dispatcher, dynamic, actualApproval, pruner);
    const events: AgentEvent[] = [];
    const sub = runtime.converse(turn).subscribe({ next: (event) => events.push(event) });
    await vi.waitFor(() => expect(events.some((event) => event.type === 'tool_approval_request')).toBe(true));
    sub.unsubscribe();
    await vi.waitFor(() => expect(approvalDb.toolApprovalRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'pending-approval', agentRunId: turn.agentRunId, status: 'pending' }, data: { status: 'expired' } }));
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('passes cancellation into an in-flight tool and skips later model calls', async () => {
    let toolSignal: AbortSignal | undefined;
    tool.execute.mockImplementation((_input, ctx) => new Promise((_resolve, reject) => {
      toolSignal = ctx.signal;
      ctx.signal.addEventListener('abort', () => reject(new Error('tool cancelled')), { once: true });
    }));
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]));
    const sub = runtime.converse(turn).subscribe();
    await vi.waitFor(() => expect(toolSignal).toBeDefined());
    sub.unsubscribe();
    expect(toolSignal!.aborted).toBe(true);
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('passes stream cancellation upstream and emits no later completion', async () => {
    let upstreamSignal: AbortSignal | undefined;
    transport.complete.mockImplementation((_target, _system, _messages, _tools, signal) => new Promise((_resolve, reject) => {
      upstreamSignal = signal;
      signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    const events: AgentEvent[] = [];
    const sub = runtime.converse(turn).subscribe({ next: (event) => events.push(event) });
    await vi.waitFor(() => expect(upstreamSignal).toBeDefined());
    sub.unsubscribe();
    expect(upstreamSignal!.aborted).toBe(true);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('terminates a subscribed stream on an explicit abort and preserves the cancellation reason', async () => {
    let upstreamSignal: AbortSignal | undefined;
    transport.complete.mockImplementation((_target, _system, _messages, _tools, signal) => new Promise((_resolve, reject) => {
      upstreamSignal = signal;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const reason = new Error('User cancelled this Agent turn');
    const error = vi.fn();
    const events: AgentEvent[] = [];
    const subscription = runtime.converse({ ...turn, signal: controller.signal }).subscribe({ next: (event) => events.push(event), error });
    await vi.waitFor(() => expect(upstreamSignal).toBeDefined());
    controller.abort(reason);
    expect(subscription.closed).toBe(true);
    expect(error).toHaveBeenCalledExactlyOnceWith(reason);
    expect(upstreamSignal!.reason).toBe(reason);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('never starts a tool if unsubscribe happens while its final execution fence is pending', async () => {
    let finishFence!: () => void;
    const assertRunActive = vi.fn(async () => {
      if (assertRunActive.mock.calls.length === 3) await new Promise<void>((resolve) => { finishFence = resolve; });
    });
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]));
    const subscription = runtime.converse({ ...turn, assertRunActive }).subscribe();
    await vi.waitFor(() => expect(finishFence).toBeDefined());
    subscription.unsubscribe();
    finishFence();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('does not execute tool calls when the model output is truncated', async () => {
    transport.complete.mockResolvedValue({ ...completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]), truncated: true });
    await expect(collect(runtime.converse(turn))).rejects.toThrow(/输出长度上限/);
    expect(tool.execute).not.toHaveBeenCalled();
  });

  it('rejects a whole batch before approvals when a later step reuses a tool call ID', async () => {
    tool.definition.requiresApproval = true;
    const call = { id: 'update-1', name: tool.definition.name, arguments: '{"quantity":5}' };
    transport.complete.mockResolvedValueOnce(completion([call])).mockResolvedValueOnce(completion([
      { ...call, id: 'update-2' }, { ...call, arguments: '{"quantity":10}' },
    ]));
    await expect(collect(runtime.converse(turn))).rejects.toThrow(/标识重复/);
    expect(transport.complete).toHaveBeenCalledTimes(2);
    expect(approval.createPending).toHaveBeenCalledTimes(1);
    expect(tool.execute).toHaveBeenCalledTimes(1);
    expect(tool.execute.mock.calls[0][0]).toEqual({ quantity: 5 });
  });

  it('bounds loops and terminates with max_steps', async () => {
    transport.complete.mockResolvedValue(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]));
    const events = await collect(runtime.converse({ ...turn, maxSteps: 1 }));
    expect(transport.complete).toHaveBeenCalledOnce();
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', stopReason: 'max_steps' }));
    expect(events.at(-1)).toEqual({ type: 'done', conversationId: turn.conversationId });
  });

  it('injects actual selected skill instructions and removes incompatible profile tools', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'ssh_run' }]);
    await collect(runtime.converse({ ...turn, profileId: 'content', skillKeys: ['code-review'] }));
    expect(transport.complete.mock.calls[0][1]).toContain('工程代码审查');
    expect(transport.complete.mock.calls[0][1]).toContain('触发条件');
    expect(transport.complete.mock.calls[0][3].map((t: any) => t.name)).toEqual(['web_search']);
  });

  it('rejects a reserved skill before resolving or calling any provider', async () => {
    await expect(collect(runtime.converse({ ...turn, skillKeys: ['skill_01'] }))).rejects.toThrow(/尚未配置/);
    expect(gateway.resolve).not.toHaveBeenCalled();
    expect(transport.complete).not.toHaveBeenCalled();
  });

  it('uses the identical resolved target for isolated experts and their tools', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent' }]);
    transport.complete.mockReset()
      .mockResolvedValueOnce(completion([{ id: 'delegate-1', name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"Find a sourced fact"}' }]))
      .mockResolvedValueOnce(completion([{ id: 'child-tool-1', name: 'web_search', arguments: '{"query":"fact"}' }]))
      .mockResolvedValueOnce({ ...completion(), text: 'Child conclusion' })
      .mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, profileId: 'coordinator' }));
    expect(gateway.resolve).toHaveBeenCalledTimes(1);
    expect(dynamic.toolsFor).toHaveBeenCalledExactlyOnceWith(turn.tenantId);
    expect(transport.complete).toHaveBeenCalledTimes(4);
    expect(transport.complete.mock.calls.every((c: any[]) => c[0] === target)).toBe(true);
    expect(transport.complete.mock.calls[1][2][0]).toEqual({ role: 'user', content: 'Find a sourced fact', images: undefined });
    expect(JSON.stringify(transport.complete.mock.calls[1][2])).not.toContain('Do the task');
    expect(transport.complete.mock.calls[1][3].map((d: any) => d.name)).not.toContain('spawn_subagent');
    expect(tool.execute).toHaveBeenCalledWith({ query: 'fact' }, expect.objectContaining({ tenantId: turn.tenantId, userId: turn.userId, modelConnectionId: target.id, agentRunId: turn.agentRunId, assertRunActive: turn.assertRunActive }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'delegate-1', output: expect.objectContaining({ result: 'Child conclusion', model: target.modelId }) }));
    expect(events.filter((e) => e.type === 'model_usage')).toHaveLength(4);
  });

  it('prevents delegation from escaping a content-only profile', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent' }]);
    transport.complete.mockResolvedValueOnce(completion([{ id: 'delegate-1', name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"bypass permissions"}' }])).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, profileId: 'content' }));
    expect(events).toContainEqual({ type: 'tool_error', toolUseId: 'delegate-1', error: '模型请求了本轮未提供的工具' });
    expect(transport.complete).toHaveBeenCalledTimes(2);
    expect(tool.execute).not.toHaveBeenCalled();
  });

  it('keeps matching parent and child wire IDs distinct in tool cards, progress and approvals', async () => {
    tool.definition.requiresApproval = true;
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent', requiresApproval: false }]);
    tool.execute.mockImplementation(async (_input, ctx) => {
      ctx.emit({ type: 'tool_progress', toolUseId: ctx.toolUseId, phase: 'reading' });
      return { output: { fact: 42 } };
    });
    const localId = 'call_0';
    transport.complete.mockResolvedValueOnce(completion([{ id: localId, name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"Find stock"}' }]))
      .mockResolvedValueOnce(completion([{ id: localId, name: tool.definition.name, arguments: '{}' }]))
      .mockResolvedValueOnce(completion()).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, profileId: 'coordinator' }));
    const starts = events.filter((event) => event.type === 'tool_use_start');
    expect(starts.map((event) => event.name)).toEqual(['spawn_subagent', tool.definition.name]);
    const [parentId, childId] = starts.map((event) => event.toolUseId);
    expect(parentId).not.toBe(childId);
    expect(approval.createPending).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ toolUseId: childId }));
    for (const type of ['tool_result', 'tool_progress', 'tool_approval_request']) {
      expect(events).toContainEqual(expect.objectContaining({ type, toolUseId: childId }));
    }
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: parentId, output: expect.objectContaining({ completed: true }) }));
    for (const modelCall of [2, 3]) {
      expect(transport.complete.mock.calls[modelCall][2]).toContainEqual(expect.objectContaining({ role: 'tool', toolCallId: localId }));
    }
  });

  it('keeps multi-expert synthesis on the selected target instead of a global judge', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'multi_agent_panel' }]);
    transport.complete.mockReset()
      .mockResolvedValueOnce(completion([{ id: 'panel-1', name: 'multi_agent_panel', arguments: '{"question":"Assess this proposal","panel":["writer","critic"]}' }]))
      .mockResolvedValueOnce({ ...completion(), text: 'Writer evidence' })
      .mockResolvedValueOnce({ ...completion(), text: 'Critic evidence' })
      .mockResolvedValueOnce({ ...completion(), text: 'Conditional recommendation' })
      .mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, profileId: 'coordinator' }));
    expect(gateway.resolve).toHaveBeenCalledTimes(1);
    expect(transport.complete.mock.calls.every((c: any[]) => c[0] === target)).toBe(true);
    expect(transport.complete.mock.calls[3][3]).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'panel-1', output: expect.objectContaining({ decision: 'Conditional recommendation' }) }));
  });

  it('reserves only dispatched model calls when the panel synthesis loses its lease', async () => {
    registry.list.mockReturnValue([{ ...tool.definition, name: 'multi_agent_panel' }]);
    transport.complete.mockResolvedValueOnce(completion([{ id: 'panel-1', name: 'multi_agent_panel', arguments: '{"question":"Review","panel":["writer","critic"]}' }]))
      .mockResolvedValueOnce(completion()).mockResolvedValueOnce(completion());
    const assertRunActive = async () => {
      if (transport.complete.mock.calls.length === 3) throw new Error('agent_run_not_active');
    };
    const consumed = vi.spyOn(HarnessBudget.prototype, 'tryConsume');
    try {
      await expect(collect(runtime.converse({ ...turn, assertRunActive }))).rejects.toThrow('agent_run_not_active');
      expect(transport.complete).toHaveBeenCalledTimes(3);
      expect(consumed.mock.calls.filter(([resource]) => resource === 'modelCalls')).toHaveLength(3);
    } finally { consumed.mockRestore(); }
  });

  it('does not expose approval tools to a standalone Skill or execute a hallucinated approval call', async () => {
    tool.definition.requiresApproval = true;
    transport.complete.mockResolvedValueOnce(completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }])).mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse({ ...turn, interactiveApprovals: false }));
    expect(approval.createPending).not.toHaveBeenCalled();
    expect(tool.execute).not.toHaveBeenCalled();
    expect(pruner.selectRelevant.mock.calls[0][1]).toEqual([]);
    expect(transport.complete.mock.calls[0][3]).toEqual([]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_error', error: '模型请求了本轮未提供的工具' }));
  });

  it.each([false, true])('filters built-in and external approval tools only for standalone execution: interactive=%s', async (interactive) => {
    const protectedTool = { ...tool.definition, name: 'ssh_run', requiresApproval: true };
    const external = { definition: { ...tool.definition, name: 'mcp_protected', requiresApproval: true }, execute: vi.fn() };
    registry.list.mockReturnValue([tool.definition, protectedTool]);
    dynamic.toolsFor.mockResolvedValue([external]);
    await collect(runtime.converse({ ...turn, profileId: 'coding', skillKeys: ['code-review'], interactiveApprovals: interactive }));
    expect(transport.complete.mock.calls[0][3].map((definition: any) => definition.name)).toEqual(interactive
      ? ['mcp_protected', 'web_search', 'ssh_run'] : ['web_search']);
  });

  it('retains private reasoning only in the next model message, never the event stream', async () => {
    transport.complete.mockReset()
      .mockResolvedValueOnce({ ...completion([{ id: 'tool-1', name: 'web_search', arguments: '{}' }]), reasoningContent: 'private-reasoning-marker' })
      .mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse(turn));
    expect(transport.complete.mock.calls[1][2].find((m: any) => m.role === 'assistant').reasoningContent).toBe('private-reasoning-marker');
    expect(JSON.stringify(events)).not.toContain('private-reasoning-marker');
  });

  it('retains opaque Responses state only in transient model history, never SSE', async () => {
    const output = [{ type: 'reasoning', id: 'rs-1', encrypted_content: 'private-responses-marker', summary: [] }, { type: 'function_call', id: 'item-1', call_id: 'tool-1', name: 'web_search', arguments: '{}' }];
    transport.complete.mockReset()
      .mockResolvedValueOnce({ ...completion([{ id: 'tool-1', itemId: 'item-1', name: 'web_search', arguments: '{}' }]), responsesOutput: output })
      .mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse(turn));
    expect(transport.complete.mock.calls[1][2].find((m: any) => m.role === 'assistant').responsesOutput).toBe(output);
    expect(JSON.stringify(events)).not.toContain('private-responses-marker');
  });

  it('marks a step-limited child as incomplete and appends its plan instead of replacing prior experts', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent' }]);
    let calls = 0;
    transport.complete.mockImplementation(async (_target, _system, messages) => {
      calls++;
      if (calls === 1) return completion([{ id: 'delegate-1', name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"Keep searching"}' }]);
      if (messages[0].content === 'Keep searching') return completion([{ id: `child-${calls}`, name: 'web_search', arguments: '{}' }]);
      return completion();
    });
    const events = await collect(runtime.converse(turn));
    const plan = events.find((e) => e.type === 'plan')!;
    expect(plan).toMatchObject({ type: 'plan', mode: 'append' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'plan_step_status', status: 'failed' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'delegate-1', output: expect.objectContaining({ completed: false, stopReason: 'max_steps' }) }));
    expect(gateway.resolve).toHaveBeenCalledTimes(1);
  });

  it('never lets a child execute a tool outside its specialist and parent grants', async () => {
    const unsafe = { ...tool, definition: { ...tool.definition, name: 'ssh_run' }, execute: vi.fn() };
    registry.list.mockReturnValue([tool.definition, unsafe.definition, { ...tool.definition, name: 'spawn_subagent' }]);
    registry.get.mockImplementation((name: string) => name === 'ssh_run' ? unsafe : tool);
    transport.complete.mockReset()
      .mockResolvedValueOnce(completion([{ id: 'delegate-1', name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"Find evidence"}' }]))
      .mockResolvedValueOnce(completion([{ id: 'escape', name: 'ssh_run', arguments: '{}' }]))
      .mockResolvedValueOnce(completion())
      .mockResolvedValueOnce(completion());
    const events = await collect(runtime.converse(turn));
    expect(unsafe.execute).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: 'tool_error', toolUseId: 'escape', error: '模型请求了本轮未提供的工具' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool_result', toolUseId: 'delegate-1', output: expect.objectContaining({ completed: false, stopReason: 'tool_error' }) }));
  });

  it('cancels a delegated expert while it waits for approval', async () => {
    tool.definition.requiresApproval = true;
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent', requiresApproval: false }]);
    transport.complete.mockReset()
      .mockResolvedValueOnce(completion([{ id: 'delegate-1', name: 'spawn_subagent', arguments: '{"kind":"researcher","task":"Look up docs"}' }]))
      .mockResolvedValueOnce(completion([{ id: 'child-tool', name: 'web_search', arguments: '{}' }]));
    let childSignal: AbortSignal | undefined;
    approval.waitFor.mockImplementation((_id, _timeout, signal) => new Promise((_resolve, reject) => { childSignal = signal; signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); }));
    const sub = runtime.converse(turn).subscribe();
    await vi.waitFor(() => expect(childSignal).toBeDefined());
    sub.unsubscribe();
    expect(childSignal!.aborted).toBe(true);
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).toHaveBeenCalledTimes(2);
  });

  it('rejects a ninth delegation under the shared root execution budget', async () => {
    registry.list.mockReturnValue([tool.definition, { ...tool.definition, name: 'spawn_subagent' }]);
    transport.complete.mockReset().mockResolvedValueOnce(completion(Array.from({ length: 9 }, (_, index) => ({ id: `delegate-${index}`, name: 'spawn_subagent', arguments: '{"kind":"translator","task":"Translate hello"}' })))).mockResolvedValue(completion());
    const events = await collect(runtime.converse(turn));
    expect(events.filter((e) => e.type === 'plan')).toHaveLength(8);
    expect(events).toContainEqual({ type: 'tool_error', toolUseId: 'delegate-8', error: '本轮委派数量已达到上限' });
    expect(gateway.resolve).toHaveBeenCalledTimes(1);
  });

  it.each(['missing', 'expired', 'unavailable'])('never dispatches a tool when the execution fence is %s', async (failure) => {
    transport.complete.mockResolvedValueOnce(completion([{ id: 'write-1', name: 'web_search', arguments: '{}' }]));
    const assertRunActive = failure === 'missing' ? undefined : vi.fn(async () => { throw new Error(failure === 'expired' ? 'agent_run_not_active' : 'database unavailable'); });
    await expect(collect(runtime.converse({ ...turn, assertRunActive }))).rejects.toThrow(failure === 'unavailable' ? 'agent_run_state_unavailable' : 'agent_run_not_active');
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).not.toHaveBeenCalled();
  });

  it('rechecks the execution fence before every provider call', async () => {
    let live = true;
    const assertRunActive = vi.fn(async () => { if (!live) throw new Error('agent_run_not_active'); });
    tool.execute.mockImplementation(async () => {
      live = false;
      return { output: { fact: 42 } };
    });
    transport.complete.mockResolvedValueOnce(completion([{ id: 'read-1', name: 'web_search', arguments: '{}' }]));

    await expect(collect(runtime.converse({ ...turn, assertRunActive }))).rejects.toThrow('agent_run_not_active');

    expect(tool.execute).toHaveBeenCalledOnce();
    expect(transport.complete).toHaveBeenCalledOnce();
  });

  it('rechecks the execution after approval and refuses stale permission before the side effect', async () => {
    tool.definition.requiresApproval = true;
    let live = true;
    approval.waitFor.mockImplementation(async () => { live = false; return { status: 'approved' }; });
    const assertRunActive = vi.fn(async () => { if (!live) throw new Error('agent_run_not_active'); });
    transport.complete.mockResolvedValueOnce(completion([{ id: 'write-1', name: 'web_search', arguments: '{}' }]));
    await expect(collect(runtime.converse({ ...turn, assertRunActive }))).rejects.toThrow('agent_run_not_active');
    expect(approval.waitFor).toHaveBeenCalledOnce();
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
    expect(tool.execute).not.toHaveBeenCalled();
  });

  it('rechecks after dispatcher scheduling immediately before executing the tool', async () => {
    let live = true;
    const assertRunActive = vi.fn(async () => { if (!live) throw new Error('agent_run_not_active'); });
    dispatcher.dispatch.mockImplementation(async (_tool, _input, _ctx, execute) => { live = false; return execute(); });
    transport.complete.mockResolvedValueOnce(completion([{ id: 'write-1', name: 'web_search', arguments: '{}' }]));
    await expect(collect(runtime.converse({ ...turn, assertRunActive }))).rejects.toThrow('agent_run_not_active');
    expect(dispatcher.dispatch).toHaveBeenCalledOnce();
    expect(tool.execute).not.toHaveBeenCalled();
    expect(transport.complete).toHaveBeenCalledOnce();
  });
});
