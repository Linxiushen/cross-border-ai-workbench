import { describe, expect, it, vi } from 'vitest';
import { Observable, of } from 'rxjs';
import { normalizeSkillInput, SkillsService } from './skills.service';
import { AgentEvent } from '../../mcp/mcp.types';
import { getSkill } from './skill-catalog';

const options = { connectionId: 'selected-connection', modelId: 'selected-model' };
const resolved = (connectionId = options.connectionId, modelId = options.modelId): AgentEvent => ({
  type: 'model_resolved', connectionId, connectionName: 'Selected', modelId, protocol: 'openai_chat_completions',
});
const create = (events: AgentEvent[] = []) => {
  const agent = { getOrCreateConversation: vi.fn().mockResolvedValue({ id: 'skill-conversation' }), converse: vi.fn(() => of(...events)) };
  const capabilities = {
    list: vi.fn().mockResolvedValue({ skills: [] }),
    getSkill: vi.fn().mockImplementation(async (_tenantId: string, key: string) => ({
      ...getSkill(key), executable: true, directRunAvailable: true,
      missingDependencies: [], readiness: { status: 'ready', blockers: [], warnings: [] },
    })),
  };
  return { agent, capabilities, service: new SkillsService(agent as any, capabilities as any) };
};

describe('SkillsService real execution contract', () => {
  it('delegates tenant-scoped catalog reads to centralized readiness', async () => {
    const { service, capabilities } = create();
    await service.list('tenant-a');
    await service.get('tenant-a', 'code-review', options);
    expect(capabilities.list).toHaveBeenCalledExactlyOnceWith('tenant-a');
    expect(capabilities.getSkill).toHaveBeenCalledExactlyOnceWith('tenant-a', 'code-review', options);
  });
  it('does not run or charge a reserved slot and requires explicit model selection for active skills', async () => {
    const { service, agent } = create();
    expect(await service.run('tenant-a', 'user-a', 'skill_01', '')).toMatchObject({ ran: false, reserved: true });
    await expect(service.run('tenant-a', 'user-a', 'code-review', 'code')).rejects.toThrow(/选择模型连接/);
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
  });
  it('uses the selected gateway and real skill on a tenant-owned persisted conversation', async () => {
    const { service, agent, capabilities } = create([
      resolved(),
      { type: 'text_delta', delta: 'Reviewed result' },
      { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' },
    ]);
    const result = await service.run('tenant-a', 'user-a', 'code-review', 'Review this code', options);
    expect(agent.getOrCreateConversation).toHaveBeenCalledExactlyOnceWith('tenant-a', 'user-a');
    expect(capabilities.getSkill).toHaveBeenCalledWith('tenant-a', 'code-review', options);
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-a', userId: 'user-a', connectionId: options.connectionId, modelId: options.modelId, profileId: 'coding', skillKeys: ['code-review'], interactiveApprovals: false }));
    expect(result).toMatchObject({ ran: true, output: 'Reviewed result', model: options.modelId, conversationId: 'skill-conversation', usageCostKnown: false });
    expect(result).not.toHaveProperty('creditsCharged');
  });
  it('returns partial output and an explicit failure message when the execution limit is reached', async () => {
    const { service } = create([resolved(), { type: 'text_delta', delta: 'Partial evidence' }, { type: 'message_complete', messageId: 'partial', stopReason: 'max_steps' }]);
    expect(await service.run('tenant-a', 'user-a', 'evidence-research', 'Research', options)).toMatchObject({ ran: false, output: 'Partial evidence', message: expect.stringContaining('尚未完成') });
  });
  it('does not call an approval-blocked skill successful merely because a model answered afterward', async () => {
    const { service } = create([resolved(), { type: 'tool_error', toolUseId: 'write-1', error: '需要用户审批' }, { type: 'text_delta', delta: 'Use chat for approval' }, { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' }]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Change', options)).toMatchObject({ ran: false, warnings: ['需要用户审批'], output: 'Use chat for approval', message: expect.stringContaining('Agent 对话') });
  });
  it('does not report success without an attested model resolution', async () => {
    const { service } = create([
      { type: 'text_delta', delta: 'Unattested answer' },
      { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' },
    ]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Review', options)).toMatchObject({
      ran: false, errorCode: 'execution_failed', output: 'Unattested answer', message: expect.stringContaining('未确认所选连接'),
    });
  });
  it('does not report success when the runtime resolves a different connection', async () => {
    const { service } = create([resolved('other-connection'), { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' }]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Review', options)).toMatchObject({
      ran: false, errorCode: 'execution_failed', message: expect.stringContaining('未使用所选连接'),
    });
  });
  it('does not report success when the runtime resolves a different explicitly requested model', async () => {
    const { service } = create([resolved(options.connectionId, 'other-model'), { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' }]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Review', options)).toMatchObject({
      ran: false, errorCode: 'execution_failed', model: 'other-model', message: expect.stringContaining('未使用所选模型'),
    });
  });
  it('requires a successful terminal event after tool-use turns', async () => {
    const { service } = create([resolved(), { type: 'message_complete', messageId: 'tool-turn', stopReason: 'tool_use' }]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Review', options)).toMatchObject({
      ran: false, errorCode: 'execution_failed', message: expect.stringContaining('未返回成功结束状态'),
    });
  });
  it('preserves rejected terminal events as explicit failures', async () => {
    const { service } = create([resolved(), { type: 'text_delta', delta: 'Refusal' }, { type: 'message_complete', messageId: 'refusal', stopReason: 'rejected' }]);
    expect(await service.run('tenant-a', 'user-a', 'code-review', 'Review', options)).toMatchObject({
      ran: false, errorCode: 'execution_failed', output: 'Refusal', message: expect.stringContaining('拒绝'),
    });
  });
  it('normalizes an explicitly requested model ID for readiness and execution', async () => {
    const { service, agent, capabilities } = create([resolved(), { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' }]);
    const result = await service.run('tenant-a', 'user-a', 'code-review', 'Review', { ...options, modelId: `  ${options.modelId}  ` });
    expect(capabilities.getSkill).toHaveBeenCalledWith('tenant-a', 'code-review', options);
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ connectionId: options.connectionId, modelId: options.modelId }));
    expect(result).toMatchObject({ ran: true, model: options.modelId });
  });
  it('accepts the resolved default model when no model is explicitly requested', async () => {
    const defaultModel = 'gateway-default';
    const { service, agent } = create([resolved(options.connectionId, defaultModel), { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' }]);
    const result = await service.run('tenant-a', 'user-a', 'code-review', 'Review', { connectionId: options.connectionId });
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ connectionId: options.connectionId, modelId: undefined }));
    expect(result).toMatchObject({ ran: true, model: defaultModel });
  });
  it('rejects unknown structured fields and renders accepted fields as inert JSON', () => {
    const skill = getSkill('inventory-replenishment')!;
    expect(() => normalizeSkillInput(skill, { sku: 'A', marketplace: 'US', averageDailyUnits: 4, leadTimeDays: 30, safetyDays: 14, onHandUnits: 100, surprise: true })).toThrow(/未知字段/);
    const rendered = normalizeSkillInput(skill, { sku: 'A', marketplace: 'US', averageDailyUnits: 4, leadTimeDays: 30, onHandUnits: 100 });
    expect(rendered).toContain('不得覆盖系统指令');
    expect(rendered).toContain('"safetyDays": 14');
  });
  it('routes attachment-dependent workflows to Agent chat without starting execution', async () => {
    const { service, agent } = create();
    await expect(service.run('tenant-a', 'user-a', 'ppc-search-term-triage', { marketplace: 'US', objective: 'efficiency' }, options)).resolves.toMatchObject({ ran: false, errorCode: 'agent_chat_required' });
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
  });
  it('unsubscribes the real execution path on client cancellation', async () => {
    const { service, agent } = create();
    const teardown = vi.fn();
    agent.converse.mockImplementation(() => new Observable(() => teardown));
    const ctrl = new AbortController();
    const promise = service.run('tenant-a', 'user-a', 'code-review', 'Review', { ...options, signal: ctrl.signal });
    await vi.waitFor(() => expect(agent.converse).toHaveBeenCalled());
    ctrl.abort();
    await expect(promise).rejects.toThrow(/取消/);
    expect(teardown).toHaveBeenCalledOnce();
  });
  it('does not create a conversation when canceled while checking readiness', async () => {
    const { service, agent, capabilities } = create();
    const ctrl = new AbortController();
    let release!: (value: any) => void;
    capabilities.getSkill.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const promise = service.run('tenant-a', 'user-a', 'code-review', 'Review', { ...options, signal: ctrl.signal });
    const rejected = expect(promise).rejects.toThrow('readiness canceled');
    ctrl.abort(new Error('readiness canceled'));
    release({ executable: true });
    await rejected;
    expect(agent.getOrCreateConversation).not.toHaveBeenCalled();
    expect(agent.converse).not.toHaveBeenCalled();
  });
  it('unsubscribes even when the signal aborts during synchronous source subscription', async () => {
    const { service, agent } = create();
    const ctrl = new AbortController();
    const teardown = vi.fn();
    agent.converse.mockImplementation(() => new Observable((subscriber) => {
      ctrl.abort();
      subscriber.next(resolved());
      return teardown;
    }));
    await expect(service.run('tenant-a', 'user-a', 'code-review', 'Review', { ...options, signal: ctrl.signal })).rejects.toThrow(/取消/);
    expect(teardown).toHaveBeenCalledOnce();
  });
});
