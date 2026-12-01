import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowSignalBus } from './signal-bus.service';

function setup() {
  const prisma = { workflowSignal: { findFirst: vi.fn().mockResolvedValue(null) },
    workflowWaitToken: { findMany: vi.fn().mockResolvedValue([]) } };
  return { prisma, bus: new WorkflowSignalBus(prisma as any) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('workflow signal waits', () => {
  it('accepts cancellation even when a specific event key is being awaited', async () => {
    vi.useFakeTimers();
    const { bus } = setup();
    const waiting = bus.waitFor('run', ['event', 'cancel'], 5000, 'approval');
    (bus as any).bus.emit('signal:run', { kind: 'cancel', eventKey: null, payload: null });
    const settled = vi.fn();
    waiting.then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ kind: 'cancel' }));
    expect(vi.getTimerCount()).toBe(0);
    expect((bus as any).bus.listenerCount('signal:run')).toBe(0);
  });

  it('loads a durable signal delivered between token creation and local subscription', async () => {
    vi.useFakeTimers();
    const { bus, prisma } = setup();
    prisma.workflowSignal.findFirst.mockResolvedValue({ kind: 'event', eventKey: 'approval', payload: { approved: true } });
    const waiting = bus.waitFor('run', ['event', 'cancel'], 5000, 'approval');
    const settled = vi.fn();
    waiting.then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ payload: { approved: true } }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('observes a durable signal written by another API process on a later poll', async () => {
    vi.useFakeTimers();
    const { bus, prisma } = setup();
    const waiting = bus.waitFor('run', ['event', 'cancel'], 5000, 'approval');
    const settled = vi.fn();
    waiting.then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    prisma.workflowSignal.findFirst.mockResolvedValue({ kind: 'event', eventKey: 'approval', payload: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ payload: 1 }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans listeners and timers on an inherited abort', async () => {
    vi.useFakeTimers();
    const { bus } = setup();
    const ctrl = new AbortController();
    const waiting = (bus.waitFor as any)('run', ['event'], 5000, 'approval', ctrl.signal);
    const rejected = expect(waiting).rejects.toThrow('node deadline');
    ctrl.abort(new Error('node deadline'));
    await vi.advanceTimersByTimeAsync(0);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    expect((bus as any).bus.listenerCount('signal:run')).toBe(0);
  });

  it('broadcasts once per run and excludes expired wait tokens', async () => {
    const { bus, prisma } = setup();
    prisma.workflowWaitToken.findMany.mockResolvedValue([{ runId: 'same' }, { runId: 'same' }, { runId: 'other' }]);
    const emit = vi.spyOn(bus, 'emit').mockResolvedValue({} as any);
    const result = await bus.event('tenant', 'approval', {}, 'user');
    expect(emit).toHaveBeenCalledTimes(2);
    expect(result.delivered).toBe(2);
    expect(prisma.workflowWaitToken.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
    }) }));
  });
});
