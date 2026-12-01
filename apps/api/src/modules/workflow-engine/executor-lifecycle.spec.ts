import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowExecutorService } from './executor.service';
import { abortableDelay } from '../../common/abortable';

function setup(action: any) {
  const prisma = {
    workflowStepRun: { create: vi.fn().mockResolvedValue({ id: 'step' }), update: vi.fn().mockResolvedValue({}) },
    workflowRun: { create: vi.fn().mockResolvedValue({ id: 'run' }), update: vi.fn().mockResolvedValue({}), findUnique: vi.fn().mockResolvedValue({ workflowId: 'workflow' }) },
    workflow: { update: vi.fn().mockResolvedValue({}) },
  };
  const actions = { get: vi.fn().mockReturnValue(action) };
  const signals = { drainUnconsumed: vi.fn().mockResolvedValue([]) };
  const dlq = { capture: vi.fn().mockResolvedValue({}) };
  const events = { emit: vi.fn() };
  const executor = new WorkflowExecutorService(prisma as any, actions as any, signals as any, dlq as any, events as any);
  const runNode = (node: any) => (executor as any).runNode(node, 'run', {}, { tenantId: 'tenant', triggeredBy: 'user', inputs: {}, workflowId: 'workflow' });
  return { executor, prisma, actions, signals, dlq, events, runNode };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('workflow execution deadlines', () => {
  it('does not leave a timeout behind after successful nodes', async () => {
    vi.useFakeTimers();
    const { runNode } = setup({ execute: vi.fn().mockResolvedValue({ outputs: { ok: true } }) });
    await runNode({ id: 'node', type: 'http_request', params: {}, timeoutSec: 60 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts action I/O when its node deadline expires', async () => {
    vi.useFakeTimers();
    let sideEffects = 0;
    let signal: AbortSignal | undefined;
    const { runNode } = setup({ execute: async (_params: any, ctx: any) => {
      signal = ctx.signal;
      await abortableDelay(5000, ctx.signal);
      sideEffects++;
      return { outputs: {} };
    } });
    const result = runNode({ id: 'node', type: 'http_request', params: {}, timeoutSec: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toMatchObject({ outputs: { _failed: true, _error: { code: 'timeout' } } });
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sideEffects).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['parallel_map', 'loop_until'])('uses one node deadline across all %s iterations', async (type) => {
    vi.useFakeTimers();
    const executed: number[] = [];
    const { runNode } = setup({ execute: async (_params: any, ctx: any) => {
      await abortableDelay(400, ctx.signal);
      executed.push(executed.length);
      return { outputs: {} };
    } });
    const result = runNode({ id: 'node', type, timeoutSec: 1,
      params: { over: [1, 2, 3, 4], action_type: 'http_request', action_params: {}, maxIterations: 4, condition: 'false' } });
    const finished = vi.fn();
    result.then(finished);
    await vi.advanceTimersByTimeAsync(1000);
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({ outputs: expect.objectContaining({ _failed: true }) }));
    expect(executed).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('captures a failed opted-in node exactly once in the dead letter queue', async () => {
    const { executor, dlq } = setup({ execute: vi.fn().mockRejectedValue(new Error('fail')) });
    const result = await executor.runWorkflow({ workflowId: 'workflow', versionId: 'version', tenantId: 'tenant', triggeredBy: 'user', inputs: {},
      definition: { nodes: [{ id: 'node', type: 'http_request', params: {}, deadLetter: true }], edges: [] } });
    expect(result.status).toBe('failed');
    expect(dlq.capture).toHaveBeenCalledTimes(1);
  });
});
