import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Observable } from 'rxjs';
import { MockAgentRuntime } from './mock-agent.runtime';
import { AgentTurnRequest } from './agent-runtime.interface';
import { AgentEvent } from '../../../mcp/mcp.types';

const request = (content = '做无线耳机的完整上架'): AgentTurnRequest => ({
  conversationId: 'conversation-1', tenantId: 'tenant-1', userId: 'user-1', history: [{ role: 'user', content }],
  agentRunId: 'run-1', assertRunActive: async () => {},
});
const collect = (stream: Observable<AgentEvent>) => new Promise<AgentEvent[]>((resolve, reject) => {
  const events: AgentEvent[] = [];
  stream.subscribe({ next: (event) => events.push(event), error: reject, complete: () => resolve(events) });
});
const text = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { type: 'text_delta' }> => e.type === 'text_delta').map((e) => e.delta).join('');

describe('MockAgentRuntime actual tool outcomes and plan progress', () => {
  let tools: Record<string, { execute: ReturnType<typeof vi.fn> }>;
  let runtime: MockAgentRuntime;
  beforeEach(() => {
    tools = {
      product_research: { execute: vi.fn().mockResolvedValue({ output: { keyword: 'earbuds', candidate_count: 1, candidates: [{ opportunity_score: 0.5 }] }, provenance: { source: 'synthetic' } }) },
      image_generate: { execute: vi.fn().mockResolvedValue({ output: { feature: '场景商品图', image_count: 1 }, artifacts: [{ kind: 'image', url: 'https://example.test/image.png' }] }) },
      listing_generate: { execute: vi.fn().mockResolvedValue({ output: { title: 'Actual product title', bullets: ['First benefit', 'Second benefit', 'Third benefit'], validation: { ok: false } } }) },
    };
    runtime = new MockAgentRuntime({ has: () => false, get: (name: string) => tools[name] } as any);
    // Remove only the simulated character-by-character delay, keeping all real
    // planning, tool execution, status events and summary generation intact.
    vi.spyOn(runtime as any, 'emitThinking').mockResolvedValue(undefined);
    vi.spyOn(runtime as any, 'emitTextStream').mockImplementation(async (out: any, value: string) => out.next({ type: 'text_delta', delta: value }));
  });

  it('advances all successful DAG steps and counts the actual title and bullets', async () => {
    const events = await collect(runtime.converse(request()));
    for (const stepId of ['s1', 's2', 's3']) {
      const statuses = events.filter((e) => e.type === 'plan_step_status' && e.stepId === stepId);
      expect(statuses.map((e: any) => e.status)).toEqual(['pending', 'running', 'done']);
      const start: any = events.find((e) => e.type === 'tool_use_start' && e.stepId === stepId);
      expect(statuses[1]).toMatchObject({ toolUseId: start.toolUseId });
      expect(statuses[2]).toMatchObject({ toolUseId: start.toolUseId, durationMs: expect.any(Number) });
    }
    const researchDone = events.findIndex((e) => e.type === 'plan_step_status' && e.stepId === 's1' && e.status === 'done');
    expect(events.findIndex((e) => e.type === 'plan_step_status' && e.stepId === 's2' && e.status === 'running')).toBeGreaterThan(researchDone);
    expect(text(events)).toContain('标题 20 字符，3 条 bullets');
    expect(text(events)).toContain('完整上架工作流执行完毕');
    expect(text(events)).not.toMatch(/undefined|5 条 bullets/);
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ provenance: { source: 'synthetic' } });
  });

  it('marks a structured provider failure failed while retaining the parallel successful output', async () => {
    tools.listing_generate.execute.mockResolvedValue({ output: { error: '生成失败：ANTHROPIC_API_KEY missing' } });
    const events = await collect(runtime.converse(request()));
    expect(events).toContainEqual(expect.objectContaining({ type: 'plan_step_status', stepId: 's2', status: 'done' }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'plan_step_status', stepId: 's3', status: 'failed' }));
    expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(2);
    expect(text(events)).toContain('已完成 2/3 步');
    expect(text(events)).toContain('文案模型未配置');
    expect(text(events)).not.toMatch(/undefined|完整上架工作流执行完毕|5 条 bullets/);
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', stopReason: 'error' }));
  });

  it('skips dependent steps when their prerequisite reports an error', async () => {
    tools.product_research.execute.mockResolvedValue({ output: { error: 'upstream failed' } });
    const events = await collect(runtime.converse(request()));
    expect(tools.image_generate.execute).not.toHaveBeenCalled();
    expect(tools.listing_generate.execute).not.toHaveBeenCalled();
    for (const stepId of ['s2', 's3']) expect(events).toContainEqual({ type: 'plan_step_status', stepId, status: 'skipped' });
    expect(text(events)).toContain('已完成 0/3 步');
    expect(text(events)).not.toContain('完整上架工作流执行完毕');
  });

  it('reports thrown tool errors as failed steps without reflecting arbitrary provider details', async () => {
    tools.image_generate.execute.mockRejectedValue(new Error('provider error containing private credential'));
    const events = await collect(runtime.converse(request()));
    expect(events).toContainEqual(expect.objectContaining({ type: 'plan_step_status', stepId: 's2', status: 'failed' }));
    expect(text(events)).toContain('已完成 2/3 步');
    expect(JSON.stringify(events)).not.toContain('private credential');
  });

  it('uses actual Listing fields for a single step without claiming validation passed', async () => {
    const events = await collect(runtime.converse(request('生成耳机listing')));
    expect(text(events)).toContain('标题 20 字符，3 条 bullets');
    expect(text(events)).not.toMatch(/undefined|符合 Amazon 限制/);
  });

  it('preserves the generated image count when summarizing a single image tool', async () => {
    const events = await collect(runtime.converse(request('生成场景图')));
    expect(text(events)).toContain('**1 张图**');
  });

  it('does not do work until subscription and delivers the initial event', async () => {
    const stream = runtime.converse(request());
    expect(tools.product_research.execute).not.toHaveBeenCalled();
    expect((runtime as any).emitThinking).not.toHaveBeenCalled();
    expect((await collect(stream))[0]).toMatchObject({ type: 'message_start' });
  });

  it.each(['missing', 'expired', 'unavailable'])('refuses tools when the durable execution fence is %s', async (failure) => {
    const assertRunActive = failure === 'missing' ? undefined : async () => { throw new Error(failure === 'expired' ? 'agent_run_not_active' : 'database unavailable'); };
    await expect(collect(runtime.converse({ ...request(), assertRunActive }))).rejects.toThrow(failure === 'unavailable' ? 'agent_run_state_unavailable' : 'agent_run_not_active');
    for (const tool of Object.values(tools)) expect(tool.execute).not.toHaveBeenCalled();
  });

  it('rechecks between DAG waves before starting dependent side effects', async () => {
    let live = true;
    tools.product_research.execute.mockImplementation(async () => { live = false; return { output: { keyword: 'earbuds' } }; });
    await expect(collect(runtime.converse({ ...request(), assertRunActive: async () => { if (!live) throw new Error('agent_run_not_active'); } }))).rejects.toThrow('agent_run_not_active');
    expect(tools.product_research.execute).toHaveBeenCalledOnce();
    expect(tools.image_generate.execute).not.toHaveBeenCalled();
    expect(tools.listing_generate.execute).not.toHaveBeenCalled();
  });

  it('passes the durable scope and an abortable signal into real tool adapters', async () => {
    await collect(runtime.converse(request('生成场景图')));
    expect(tools.image_generate.execute).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ tenantId: 'tenant-1', userId: 'user-1', conversationId: 'conversation-1', agentRunId: 'run-1', assertRunActive: expect.any(Function), signal: expect.any(AbortSignal) }));
  });

  it('aborts an in-flight tool when unsubscribed and does not start later DAG steps', async () => {
    let signal: AbortSignal | undefined;
    tools.product_research.execute.mockImplementation((_input, ctx) => new Promise((_resolve, reject) => { signal = ctx.signal; ctx.signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true }); }));
    const subscription = runtime.converse(request()).subscribe();
    await vi.waitFor(() => expect(signal).toBeDefined());
    subscription.unsubscribe();
    expect(signal!.aborted).toBe(true);
    expect(tools.image_generate.execute).not.toHaveBeenCalled();
    expect(tools.listing_generate.execute).not.toHaveBeenCalled();
  });

  it('closes a still-subscribed stream on caller abort and cancels the active tool', async () => {
    let toolSignal: AbortSignal | undefined;
    tools.product_research.execute.mockImplementation((_input, ctx) => new Promise((_resolve, reject) => {
      toolSignal = ctx.signal;
      ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const reason = new Error('Caller stopped the tool');
    const error = vi.fn();
    const subscription = runtime.converse({ ...request(), signal: controller.signal }).subscribe({ error });
    await vi.waitFor(() => expect(toolSignal).toBeDefined());
    controller.abort(reason);
    expect(subscription.closed).toBe(true);
    expect(error).toHaveBeenCalledExactlyOnceWith(reason);
    expect(toolSignal!.reason).toBe(reason);
    expect(tools.image_generate.execute).not.toHaveBeenCalled();
    expect(tools.listing_generate.execute).not.toHaveBeenCalled();
  });

  it('rejects a pre-aborted request before checking the fence or starting tools', () => {
    const controller = new AbortController();
    controller.abort();
    const error = vi.fn();
    const assertRunActive = vi.fn();
    const subscription = runtime.converse({ ...request(), assertRunActive, signal: controller.signal }).subscribe({ error });
    expect(subscription.closed).toBe(true);
    expect(error).toHaveBeenCalledExactlyOnceWith(controller.signal.reason);
    expect(assertRunActive).not.toHaveBeenCalled();
    for (const tool of Object.values(tools)) expect(tool.execute).not.toHaveBeenCalled();
  });

  it('recalls memory only with the authenticated user and inherited execution', async () => {
    const memory = { execute: vi.fn().mockResolvedValue({ output: { items: [] } }) };
    const registry = (runtime as any).registry;
    registry.has = () => true;
    registry.get = (name: string) => name === 'memory_recall' ? memory : tools[name];
    await collect(runtime.converse(request('你好')));
    expect(memory.execute).toHaveBeenCalledWith({ category: 'preference' }, expect.objectContaining({ tenantId: 'tenant-1', userId: 'user-1', conversationId: 'conversation-1', agentRunId: 'run-1' }));
  });

  it('does not bypass an approval requirement in the mock execution path', async () => {
    (tools.image_generate as any).definition = { requiresApproval: true };
    const events = await collect(runtime.converse(request('生成场景图')));
    expect(tools.image_generate.execute).not.toHaveBeenCalled();
    expect(events).toContainEqual(expect.objectContaining({ type: 'message_complete', stopReason: 'error' }));
  });

  it('refuses mock billing after the execution fence is lost', async () => {
    let live = true;
    const billing = { chargeUsage: vi.fn() };
    (runtime as any).billing = billing;
    (runtime as any).emitTextStream.mockImplementation(async () => { live = false; });
    await expect(collect(runtime.converse({ ...request('你好'), assertRunActive: async () => { if (!live) throw new Error('agent_run_not_active'); } }))).rejects.toThrow('agent_run_not_active');
    expect(billing.chargeUsage).not.toHaveBeenCalled();
  });
});
