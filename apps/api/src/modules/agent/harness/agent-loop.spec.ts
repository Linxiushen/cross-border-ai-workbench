import { describe, expect, it, vi } from 'vitest';
import { reserveToolCallBatch, runAgentLoop, runToolBatch } from './agent-loop';
import { HarnessBudget } from './budget';
import type { HarnessEvent } from './lifecycle';

describe('shared agent loop', () => {
  it('charges a revision and a tool round to the same model-step budget', async () => {
    const dispatch = vi.fn(async () => {});
    const events: HarnessEvent[] = [];
    const decisions: number[] = [];
    const result = await runAgentLoop({
      maxSteps: 2,
      onEvent: event => { events.push(event); },
      step: async index => {
        decisions.push(index);
        return index === 0 ? { kind: 'continue' } : { kind: 'tools', execute: dispatch };
      },
    });
    expect(result).toEqual({ kind: 'max_steps' });
    expect(decisions).toEqual([0, 1]);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(events.at(-1)).toEqual({ type: 'run_finished', reason: 'max_steps', steps: 2 });
  });

  it.each([[-1, 0], [Infinity, 0], [NaN, 0], [1.5, 1], [1000, 24]])('bounds a requested budget of %s to %s model calls', async (limit, count) => {
    const step = vi.fn(async () => ({ kind: 'continue' as const }));
    await expect(runAgentLoop({ maxSteps: limit, step })).resolves.toEqual({ kind: 'max_steps' });
    expect(step).toHaveBeenCalledTimes(count);
  });

  it('discards a model decision that arrives after cancellation', async () => {
    const cancel = new AbortController();
    const dispatch = vi.fn();
    const onEvent = vi.fn();
    await expect(runAgentLoop({ maxSteps: 2, signal: cancel.signal, onEvent, step: async () => {
      cancel.abort(new Error('stopped'));
      return { kind: 'tools', execute: dispatch };
    } })).rejects.toThrow('stopped');
    expect(dispatch).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'run_finished', reason: 'aborted', steps: 1 });
  });

  it('propagates a tool exception and records one terminal outcome', async () => {
    const events: HarnessEvent[] = [];
    await expect(runAgentLoop({ maxSteps: 2, onEvent: e => { events.push(e); }, step: async () => ({
      kind: 'tools', execute: async () => { throw new Error('lease expired'); },
    }) })).rejects.toThrow('lease expired');
    expect(events.filter(e => e.type === 'run_finished')).toEqual([{ type: 'run_finished', reason: 'error', steps: 1 }]);
  });
  it('releases an admission if cancellation arrives before actual model dispatch', async () => {
    const budget = new HarnessBudget({ modelCalls: 1, delegations: 0 });
    const controller = new AbortController();
    const events: HarnessEvent[] = [];
    const step = vi.fn(async () => ({ kind: 'finish' as const, value: 'ok' }));
    await expect(runAgentLoop({ maxSteps: 2, step, modelBudget: { shared: budget, exhaustedValue: 'exhausted' },
      signal: controller.signal, onEvent: event => {
        events.push(event);
        if (event.type === 'step_started') {
          expect(budget.tryConsume('modelCalls')).toBe(false);
          controller.abort(new Error('cancel before dispatch'));
        }
      },
    })).rejects.toThrow('cancel before dispatch');
    expect(budget.remaining().modelCalls).toBe(1);
    expect(step).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ type: 'run_finished', reason: 'aborted', steps: 0 });
  });
});

describe('shared tool batch', () => {
  it('reserves unique calls atomically, including against calls accepted in earlier steps', () => {
    const seen = new Set(['past']);
    for (const ids of [['new', 'past'], ['new', 'new'], ['new', ' '], Array.from({ length: 17 }, (_, i) => String(i))]) {
      expect(reserveToolCallBatch(ids.map(id => ({ id })), seen)).toBe(false);
      expect([...seen]).toEqual(['past']);
    }
    expect(reserveToolCallBatch([{ id: 'new' }, { id: 'another' }], seen)).toBe(true);
    expect([...seen]).toEqual(['past', 'new', 'another']);
  });
  it.each([
    [{ id: 'one' }, { id: 'one' }], [{ id: ' ' }],
    Array.from({ length: 17 }, (_, i) => ({ id: String(i) })),
  ])('rejects invalid batches before invoking tools', async (...calls) => {
    const dispatch = vi.fn();
    await expect(runToolBatch(calls, 'sequential', undefined, dispatch)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('stops sequential dispatch when the owner cancels the first tool', async () => {
    const cancel = new AbortController();
    const dispatch = vi.fn(async () => { cancel.abort(new Error('stopped')); });
    await expect(runToolBatch([{ id: 'a' }, { id: 'b' }], 'sequential', cancel.signal, dispatch)).rejects.toThrow('stopped');
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('keeps parallel observations in request order even when the first completes last', async () => {
    let finish!: (value: string) => void;
    const first = new Promise<string>(resolve => { finish = resolve; });
    const result = runToolBatch([{ id: 'a' }, { id: 'b' }], 'parallel-settled', undefined, async call => {
      if (call.id === 'a') return first;
      throw new Error('tool failed');
    });
    finish('first');
    await expect(result).resolves.toEqual([{ status: 'fulfilled', value: 'first' }, { status: 'rejected', reason: new Error('tool failed') }]);
  });
});
