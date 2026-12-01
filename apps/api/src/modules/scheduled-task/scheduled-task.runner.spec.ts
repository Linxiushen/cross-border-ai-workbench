import { afterEach, describe, expect, it, vi } from 'vitest';
import { NEVER, Observable, of, Subject, throwError } from 'rxjs';
import { ScheduledTaskRunner } from './scheduled-task.runner';

const dueJob = (id = 'job-1') => ({
  id, tenantId: 'tenant', userId: 'user', name: 'Daily research',
  prompt: 'Research my market', cronExpr: '* * * * *', nextRunAt: new Date('2026-11-11T07:00:00Z'),
});

function setup(stream: Observable<any> = of({ type: 'done' })) {
  const prisma = {
    scheduledJob: { findMany: vi.fn().mockResolvedValue([dueJob()]), updateMany: vi.fn().mockResolvedValue({ count: 1 }), update: vi.fn().mockResolvedValue({}) },
    conversation: { create: vi.fn().mockResolvedValue({ id: 'conversation' }) },
  };
  const agent = { converse: vi.fn().mockReturnValue(stream) };
  const notifications = { push: vi.fn().mockResolvedValue({ id: 'notification' }) };
  return { prisma, agent, notifications, runner: new ScheduledTaskRunner(prisma as any, agent as any, notifications as any) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('scheduled Agent lifecycle', () => {
  it('drains pending conversation creation before allowing database disconnect', async () => {
    let finish!: (value: any) => void;
    const { runner, prisma, agent } = setup();
    prisma.conversation.create.mockImplementation(() => new Promise((r) => { finish = r; }));
    await runner.tick();
    let drained = false;
    const original = runner.stopAndDrain();
    const drain = original.then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish({ id: 'conversation' }); await drain;
    expect(agent.converse).not.toHaveBeenCalled();
    expect(runner.stopAndDrain()).toBe(original);
  });
  it('does not run work whose durable claim failed', async () => {
    const { runner, prisma, agent } = setup();
    prisma.scheduledJob.updateMany.mockRejectedValue(new Error('DB offline'));
    prisma.scheduledJob.update.mockRejectedValue(new Error('DB offline'));
    await runner.tick();
    expect(agent.converse).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it('only one runner can claim the same due occurrence', async () => {
    const a = setup();
    a.prisma.scheduledJob.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const b = new ScheduledTaskRunner(a.prisma as any, a.agent as any, a.notifications as any);
    await Promise.all([a.runner.tick(), b.tick()]);
    expect(a.agent.converse).toHaveBeenCalledTimes(1);
    expect(a.prisma.scheduledJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'job-1', enabled: true, nextRunAt: dueJob().nextRunAt }),
    }));
  });

  it('isolates a malformed cron row so later due work still runs', async () => {
    const { runner, prisma, agent } = setup();
    prisma.scheduledJob.findMany.mockResolvedValue([{ ...dueJob('bad'), cronExpr: 'bad cron' }, dueJob('valid')]);
    await runner.tick();
    expect(agent.converse).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes the Agent at the execution deadline and reports timeout', async () => {
    vi.useFakeTimers();
    const teardown = vi.fn();
    const { runner, notifications } = setup(new Observable(() => teardown));
    await runner.tick();
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(teardown).toHaveBeenCalledTimes(1);
    expect(notifications.push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warning', title: expect.stringContaining('超时') }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports observable errors and terminal model failures as failures', async () => {
    for (const stream of [throwError(() => new Error('provider unavailable')), of({ type: 'message_complete', stopReason: 'error' }, { type: 'done' })]) {
      const { runner, notifications } = setup(stream);
      await runner.tick();
      await vi.waitFor(() => expect(notifications.push).toHaveBeenCalledTimes(1));
      expect(notifications.push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', title: expect.stringContaining('失败') }));
    }
  });

  it('cleans synchronous completion timers and replaces revised draft text', async () => {
    vi.useFakeTimers();
    const { runner, notifications } = setup(of(
      { type: 'text_delta', delta: 'DRAFT' }, { type: 'message_revise' },
      { type: 'text_delta', delta: 'Final report' }, { type: 'done' },
    ));
    await runner.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(notifications.push).toHaveBeenCalledWith(expect.objectContaining({ body: 'Final report' }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds in-flight work across repeated scheduler ticks', async () => {
    const { runner, prisma, agent } = setup(NEVER);
    prisma.scheduledJob.findMany.mockResolvedValue(Array.from({ length: 20 }, (_, i) => dueJob(`job-${i}`)));
    await runner.tick();
    await runner.tick();
    expect(agent.converse.mock.calls.length).toBeLessThanOrEqual(4);
    (runner as any).onModuleDestroy?.();
  });

  it('stops outstanding Agent subscriptions on module shutdown', async () => {
    vi.useFakeTimers();
    const stream = new Subject<any>();
    const { runner, agent, notifications } = setup(stream);
    await runner.tick();
    (runner as any).onModuleDestroy?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(stream.observed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(notifications.push).not.toHaveBeenCalled();
    await runner.tick();
    expect(agent.converse).toHaveBeenCalledTimes(1);
  });
});
