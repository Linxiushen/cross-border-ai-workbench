import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobQueueService } from './job-queue.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function setup() {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    jobQueueItem: {
      update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue({ status: 'dead' }), create: vi.fn(),
    },
  };
  return { prisma, queue: new JobQueueService(prisma as any) };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('queue concurrency and ownership', () => {
  it('shares one bounded drain between explicit shutdown and the Nest hook', async () => {
    vi.useFakeTimers();
    const { queue } = setup();
    (queue as any).track(new Promise(() => {}));
    const first = queue.stopAndDrain();
    expect(queue.onModuleDestroy()).toBe(first);
    await vi.advanceTimersByTimeAsync(10_000);
    await first;
    expect(queue.stopAndDrain()).toBe(first);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not overlap slow claims from consecutive timer ticks', async () => {
    vi.useFakeTimers();
    const { prisma, queue } = setup();
    const pending = deferred<any[]>();
    prisma.$queryRaw.mockReturnValue(pending.promise);
    queue.registerWorker('slow-db', vi.fn(), { pollMs: 100, batchSize: 2 });
    await vi.advanceTimersByTimeAsync(500);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    pending.resolve([]);
    await queue.onModuleDestroy();
  });

  it('caps running handlers until capacity is released', async () => {
    vi.useFakeTimers();
    const { prisma, queue } = setup();
    const pending = deferred<void>();
    let nextId = 0n;
    prisma.$queryRaw.mockImplementation(async () => [{ id: ++nextId, payload: {}, attempts: 1, max_attempts: 3 }]);
    const handler = vi.fn().mockReturnValue(pending.promise);
    queue.registerWorker('work', handler, { pollMs: 100, batchSize: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(handler).toHaveBeenCalledTimes(2);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(100);
    expect(handler.mock.calls.length).toBeGreaterThan(2);
    await queue.onModuleDestroy();
  });

  it('releases a claim returning after shutdown without invoking its handler', async () => {
    vi.useFakeTimers();
    const { prisma, queue } = setup();
    const claim = deferred<any[]>();
    prisma.$queryRaw.mockReturnValue(claim.promise);
    const handler = vi.fn();
    queue.registerWorker('work', handler, { pollMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    const stopped = queue.onModuleDestroy();
    claim.resolve([{ id: 1n, payload: {}, attempts: 1, max_attempts: 3 }]);
    await stopped;
    await vi.advanceTimersByTimeAsync(0);
    expect(handler).not.toHaveBeenCalled();
    expect(prisma.jobQueueItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 1n, status: 'running', attempts: 1, lockedBy: expect.any(String) }),
      data: expect.objectContaining({ status: 'pending', attempts: { decrement: 1 } }),
    }));
  });

  it.each([false, true])('fences stale handler completion and failure, failure=%s', async (failure) => {
    const { prisma, queue } = setup();
    const handler = failure ? vi.fn().mockRejectedValue(new Error('upstream failed')) : vi.fn().mockResolvedValue(undefined);
    // Direct execution isolates the ownership write from claim SQL.
    (queue as any).handlers.set('work', handler);
    await (queue as any).run('work', { id: 7n, payload: {}, attempts: 2, max_attempts: 3 });
    expect(prisma.jobQueueItem.update).not.toHaveBeenCalled();
    expect(prisma.jobQueueItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 7n, status: 'running', lockedBy: expect.any(String), attempts: 2 },
    }));
  });

  it('rejects duplicate registrations instead of leaking pollers', async () => {
    vi.useFakeTimers();
    const { queue } = setup();
    queue.registerWorker('duplicate', vi.fn());
    expect(() => queue.registerWorker('duplicate', vi.fn())).toThrow(/already registered/i);
    await queue.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replays atomically so two administrators cannot reset already running work', async () => {
    const { prisma, queue } = setup();
    prisma.jobQueueItem.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prisma.jobQueueItem.findUnique.mockResolvedValue({ status: 'running' });
    const results = await Promise.all([queue.replay(9n), queue.replay(9n)]);
    expect(results.filter((r) => r.replayed)).toHaveLength(1);
    expect(results.find((r) => !r.replayed)?.status).toBe('running');
    expect(prisma.jobQueueItem.update).not.toHaveBeenCalled();
  });

  it('keeps long-running owned jobs alive for the stuck-job reclaimer', async () => {
    vi.useFakeTimers();
    const { prisma, queue } = setup();
    const pending = deferred<void>();
    (queue as any).handlers.set('long', () => pending.promise);
    const run = (queue as any).run('long', { id: 1n, payload: {}, attempts: 1, max_attempts: 3 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prisma.jobQueueItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 1n, status: 'running', attempts: 1 }),
      data: { lockedAt: expect.any(Date) },
    }));
    pending.resolve();
    await run;
    expect(vi.getTimerCount()).toBe(0);
  });
});
