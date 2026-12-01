import { afterEach, describe, expect, it, vi } from 'vitest';
import { Observable, of, throwError } from 'rxjs';
import { EvalService } from './eval.service';
import type { AgentEvent } from '../../mcp/mcp.types';
import { EVAL_SAFE_TOOL_NAMES } from './eval-execution';

const opts = { tenantId: 'tenant-a', userId: 'user-a', datasetId: 'dataset', connectionId: 'chosen-connection', modelId: 'chosen-model' };
const resolved: AgentEvent = { type: 'model_resolved', connectionId: opts.connectionId, connectionName: 'Chosen', modelId: opts.modelId, protocol: 'openai_chat_completions' };
const done: AgentEvent = { type: 'message_complete', messageId: 'answer', stopReason: 'end_turn' };
const create = (events: AgentEvent[] = [resolved, done], cases: any[] = [{ id: 'one', prompt: 'safe test' }]) => {
  const prisma = {
    evalDataset: { findUnique: vi.fn().mockResolvedValue({ id: 'dataset', tenantId: 'tenant-a', isPublic: false, cases }) },
    evalRun: {
      create: vi.fn().mockResolvedValue({ id: 'eval-run' }),
      update: vi.fn().mockResolvedValue({ id: 'eval-run' }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    conversation: { create: vi.fn().mockResolvedValue({ id: 'eval-conversation' }) },
  };
  const agent = { converse: vi.fn(() => of(...events)) };
  const gateway = { resolve: vi.fn().mockResolvedValue({ id: opts.connectionId, modelId: opts.modelId, capabilities: { toolCalling: true } }) };
  const service = new (EvalService as any)(prisma, agent, gateway) as EvalService;
  return { service, prisma, agent, gateway };
};
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('evaluation execution lifecycle', () => {
  it('cannot award full marks to an upstream error with no assertions', async () => {
    const { service, agent, prisma } = create();
    agent.converse.mockImplementation(() => throwError(() => new Error('provider SECRET BODY')));
    const report = await service.run(opts);
    expect(report.details[0]).toMatchObject({ passed: false, score: 0 });
    expect(JSON.stringify(report)).not.toContain('SECRET BODY');
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', finishedAt: expect.any(Date) }) }));
  });

  it.each(['max_steps', 'error', 'rejected'] as const)('cannot pass terminal state %s with matching content', async (stopReason) => {
    const { service } = create([resolved, { type: 'text_delta', delta: 'expected' }, { ...done, stopReason }], [{ id: 'one', prompt: 'safe', mustContain: ['expected'] }]);
    expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
  });

  it('does not accept an unattested or incomplete stream', async () => {
    for (const events of [[done], [resolved]]) {
      const { service } = create(events);
      expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
    }
  });

  it('does not pass a failed tool merely because it was routed and a final answer followed', async () => {
    const { service } = create([resolved, { type: 'tool_use_start', toolUseId: 'tool', name: 'memory_recall' }, { type: 'tool_error', toolUseId: 'tool', error: 'provider PRIVATE' }, done], [{ id: 'one', prompt: 'safe', expectedTools: ['memory_recall'] }]);
    const result = (await service.run(opts)).details[0];
    expect(result).toMatchObject({ passed: false, score: 0, toolsCalled: ['memory_recall'] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('evaluates only the revised answer', async () => {
    const { service } = create([resolved, { type: 'text_delta', delta: 'obsolete forbidden' }, { type: 'message_revise', reason: 'grounding' }, { type: 'text_delta', delta: 'correct final' }, done], [{ id: 'one', prompt: 'safe', mustContain: ['correct final'], mustNotContain: ['forbidden'] }]);
    expect((await service.run(opts)).details[0]).toMatchObject({ passed: true, score: 1, output: 'correct final' });
  });

  it('uses and records the resolved selected model rather than process environment labels', async () => {
    const { service, agent, gateway, prisma } = create();
    expect(await service.run({ ...opts, modelId: '  chosen-model  ' } as any)).toMatchObject({ passed: 1 });
    expect(gateway.resolve).toHaveBeenCalledExactlyOnceWith('tenant-a', 'chosen-connection', 'chosen-model');
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ connectionId: opts.connectionId, modelId: opts.modelId, interactiveApprovals: false }));
    expect(prisma.evalRun.create).toHaveBeenCalledWith({ data: expect.objectContaining({ model: 'chosen-model', agentRuntime: 'gateway' }) });
  });

  it('grants only reviewed local calculations and rules, with no interactive approval bypass', async () => {
    const { service, agent } = create();
    await service.run(opts);
    expect(agent.converse).toHaveBeenCalledWith(expect.objectContaining({ allowedToolNames: [...EVAL_SAFE_TOOL_NAMES], interactiveApprovals: false }));
    expect(EVAL_SAFE_TOOL_NAMES).toContain('breakeven_acos');
    for (const unsafe of ['memory_save', 'image_generate', 'spawn_subagent', 'multi_agent_panel', 'landed_cost_estimator', 'web_search', 'knowledge_search']) expect(EVAL_SAFE_TOOL_NAMES).not.toContain(unsafe);
  });

  it('does not report a side-effect requirement as satisfied without executing it', async () => {
    const { service } = create([resolved, done], [{ id: 'one', prompt: 'save memory', expectedTools: ['memory_save'] }]);
    expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0, failures: ['missing tool: memory_save'] });
  });

  it('rejects a missing model connection before creating a run or conversation', async () => {
    const { service, gateway, prisma } = create();
    await expect(service.run({ ...opts, connectionId: undefined } as any)).rejects.toThrow(/模型连接/);
    expect(gateway.resolve).not.toHaveBeenCalled();
    expect(prisma.evalRun.create).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it('cannot pass a different runtime model or connection', async () => {
    const { service } = create([{ ...resolved, connectionId: 'wrong' }, done]);
    expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
  });

  it('terminates a hanging case within its configured budget', async () => {
    vi.useFakeTimers(); vi.stubEnv('EVAL_CASE_TIMEOUT_MS', '1000');
    const { service, agent, prisma } = create();
    const teardown = vi.fn();
    agent.converse.mockImplementation(() => new Observable(() => teardown));
    const pending = service.run(opts);
    await vi.waitFor(() => expect(agent.converse).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(1001);
    expect((await pending).details[0]).toMatchObject({ passed: false, score: 0, errorCode: 'case_timeout' });
    expect(teardown).toHaveBeenCalledOnce();
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
  });

  it('aborts the whole run deadline, stops later cases and saves a failed terminal record', async () => {
    vi.useFakeTimers(); vi.stubEnv('EVAL_RUN_TIMEOUT_MS', '1000');
    const { service, agent, prisma } = create([], [{ id: 'one', prompt: 'safe' }, { id: 'two', prompt: 'safe' }]);
    const teardown = vi.fn(); agent.converse.mockImplementation(() => new Observable(() => teardown));
    const pending = service.run(opts);
    const rejected = expect(pending).rejects.toThrow(/评测.*超时/);
    await vi.waitFor(() => expect(agent.converse).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(1001);
    await rejected;
    expect(agent.converse).toHaveBeenCalledOnce();
    expect(teardown).toHaveBeenCalledOnce();
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', failed: 2, finishedAt: expect.any(Date) }) }));
  });

  it('unsubscribes when the request is canceled during synchronous source subscription', async () => {
    const ctrl = new AbortController();
    const { service, agent, prisma } = create();
    const teardown = vi.fn();
    agent.converse.mockImplementation(() => new Observable(() => { ctrl.abort(new Error('client canceled')); return teardown; }));
    await expect(service.run({ ...opts, signal: ctrl.signal } as any)).rejects.toThrow('client canceled');
    expect(teardown).toHaveBeenCalledOnce();
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
  });

  it('finalizes failed cases when conversation creation or synchronous converse setup throws', async () => {
    const preparation = create(); preparation.prisma.conversation.create.mockRejectedValue(new Error('DB internal secret'));
    expect((await preparation.service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
    const source = create(); source.agent.converse.mockImplementation(() => { throw new Error('setup private'); });
    expect((await source.service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
    for (const item of [preparation, source]) expect(item.prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
  });

  it('leaves ordinary assertion failures as a completed evaluation with a bounded partial score', async () => {
    const { service, prisma } = create([resolved, { type: 'text_delta', delta: 'present' }, done], [{ id: 'one', prompt: 'safe', mustContain: ['present', 'missing'] }]);
    expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0.5 });
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'done' }) }));
  });

  it.each([{ cases: [null] }, { cases: [{ id: 'bad', prompt: '' }] }, { cases: [{ id: 'same', prompt: 'a' }, { id: 'same', prompt: 'b' }] }])('rejects malformed datasets before run writes', async ({ cases }) => {
    const { service, prisma } = create([], cases);
    await expect(service.run(opts)).rejects.toThrow();
    expect(prisma.evalRun.create).not.toHaveBeenCalled();
  });

  it('drains the failed report write before shutdown completes and rejects late runs', async () => {
    const { service, agent, prisma } = create();
    agent.converse.mockImplementation(() => new Observable(() => {}));
    let release!: () => void;
    prisma.evalRun.update.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ id: 'eval-run' }); }));
    const pending = service.run(opts); const rejected = expect(pending).rejects.toThrow(/停止/);
    await vi.waitFor(() => expect(agent.converse).toHaveBeenCalledOnce());
    const draining = (service as any).stopAndDrain();
    let drained = false; void draining.then(() => { drained = true; });
    await vi.waitFor(() => expect(prisma.evalRun.update).toHaveBeenCalledOnce());
    expect(drained).toBe(false);
    await expect(service.run(opts)).rejects.toMatchObject({ status: 503 });
    release(); await rejected; await draining;
    expect(drained).toBe(true);
  });

  it('waits for a pending run creation on shutdown, then finalizes that row without calling the model', async () => {
    const { service, prisma, agent } = create();
    let release!: () => void;
    prisma.evalRun.create.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ id: 'eval-run' }); }));
    const pending = service.run(opts); const rejected = expect(pending).rejects.toThrow(/停止/);
    await vi.waitFor(() => expect(prisma.evalRun.create).toHaveBeenCalledOnce());
    const draining = service.stopAndDrain();
    expect(service.stopAndDrain()).toBe(draining);
    let drained = false; void draining.then(() => { drained = true; });
    await Promise.resolve(); expect(drained).toBe(false);
    release(); await rejected; await draining;
    expect(agent.converse).not.toHaveBeenCalled();
    expect(prisma.evalRun.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', failed: 1 }) }));
  });

  it('finishes an already-started successful report save after client cancellation', async () => {
    const { service, prisma } = create(); const ctrl = new AbortController();
    let release!: () => void;
    prisma.evalRun.update.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ id: 'eval-run' }); }));
    const pending = service.run({ ...opts, signal: ctrl.signal });
    await vi.waitFor(() => expect(prisma.evalRun.update).toHaveBeenCalledOnce());
    ctrl.abort(new Error('client left after completion'));
    release(); expect(await pending).toMatchObject({ status: 'done', passed: 1 });
    expect(prisma.evalRun.update).toHaveBeenCalledOnce();
  });

  it('attempts a failed terminal save when the first terminal persistence fails', async () => {
    const { service, prisma } = create();
    prisma.evalRun.update.mockRejectedValueOnce(new Error('terminal database unavailable'));
    await expect(service.run(opts)).rejects.toThrow('terminal database unavailable');
    expect(prisma.evalRun.update).toHaveBeenCalledTimes(2);
    expect(prisma.evalRun.update.mock.calls[1][0]).toMatchObject({ data: { status: 'failed', finishedAt: expect.any(Date) } });
  });

  it('unsubscribes immediately when an approval event or oversized output occurs', async () => {
    for (const event of [
      { type: 'tool_approval_request', toolUseId: 'unsafe', toolName: 'mcp_write', approvalId: 'approval', input: {} },
      { type: 'text_delta', delta: 'x'.repeat(200_001) },
    ] as AgentEvent[]) {
      const { service, agent } = create(); const teardown = vi.fn();
      agent.converse.mockImplementation(() => new Observable((out) => { out.next(resolved); out.next(event); return teardown; }));
      expect((await service.run(opts)).details[0]).toMatchObject({ passed: false, score: 0 });
      expect(teardown).toHaveBeenCalledOnce();
    }
  });

  it('reconciles crashed running rows only within the caller tenant and after the hard execution limit', async () => {
    const { service, prisma } = create(); const now = Date.now();
    await service.listRuns('tenant-a');
    const query = prisma.evalRun.updateMany.mock.calls[0][0] as any;
    expect(query.where).toMatchObject({ tenantId: 'tenant-a', status: 'running' });
    expect(query.where.startedAt.lt.getTime()).toBeGreaterThanOrEqual(now - 3_660_000);
    expect(query.where.startedAt.lt.getTime()).toBeLessThanOrEqual(Date.now() - 3_660_000);
    expect(query.data).toMatchObject({ status: 'failed', finishedAt: expect.any(Date) });
  });
});
