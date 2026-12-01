import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageScheduler } from './image.scheduler';

describe('persistent image dispatch lifecycle', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('can pause workers without consuming or discarding persisted jobs', async () => {
    vi.useFakeTimers();
    vi.stubEnv('IMAGE_WORKER_ENABLED', 'false');
    const queue = { claimNext: vi.fn() };
    const worker = { execute: vi.fn() };
    const scheduler = new ImageScheduler(queue as any, worker as any);
    scheduler.onApplicationBootstrap();
    scheduler.wake();
    await vi.advanceTimersByTimeAsync(5_000);
    scheduler.onModuleDestroy();
    expect(queue.claimNext).not.toHaveBeenCalled();
    expect(worker.execute).not.toHaveBeenCalled();
  });

  it('finds durable work on a later poll without relying on a create notification', async () => {
    vi.useFakeTimers();
    vi.stubEnv('IMAGE_WORKER_ENABLED', 'true');
    const lease = { id: 'persisted-job', token: 'owned-lease' };
    const queue = { claimNext: vi.fn().mockResolvedValue(null) };
    const worker = { execute: vi.fn().mockResolvedValue(undefined) };
    const scheduler = new ImageScheduler(queue as any, worker as any);
    scheduler.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    queue.claimNext.mockResolvedValueOnce(lease);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(worker.execute).toHaveBeenCalledExactlyOnceWith(lease.id, lease);
    scheduler.onModuleDestroy();
    const polls = queue.claimNext.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(queue.claimNext).toHaveBeenCalledTimes(polls);
  });

  it('keeps polling after a database dispatch failure', async () => {
    vi.useFakeTimers();
    const queue = { claimNext: vi.fn().mockRejectedValueOnce(new Error('Database temporarily unavailable')).mockResolvedValue(null) };
    const scheduler = new ImageScheduler(queue as any, { execute: vi.fn() } as any);
    scheduler.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(queue.claimNext).toHaveBeenCalledTimes(2);
    scheduler.onModuleDestroy();
  });

  it('returns a claim that completes after shutdown without starting paid work', async () => {
    let finishClaim!: (value: any) => void;
    const lease = { id: 'late-job', token: 'claim' };
    const queue = { claimNext: vi.fn(() => new Promise((r) => { finishClaim = r; })), updateOwned: vi.fn().mockResolvedValue(undefined) };
    const worker = { execute: vi.fn() };
    const scheduler = new ImageScheduler(queue as any, worker as any);
    scheduler.wake();
    const drain = scheduler.stopAndDrain();
    finishClaim(lease);
    await drain;
    expect(worker.execute).not.toHaveBeenCalled();
    expect(queue.updateOwned).toHaveBeenCalledWith(lease, expect.objectContaining({ status: 'queued', leaseToken: null, attemptCount: { decrement: 1 } }));
    expect(scheduler.stopAndDrain()).toBe(drain);
  });

  it('waits for submitted generation bookkeeping before Prisma may disconnect', async () => {
    let finish!: () => void;
    const lease = { id: 'running-job', token: 'claim' };
    const queue = { claimNext: vi.fn().mockResolvedValueOnce(lease).mockResolvedValue(null) };
    const worker = { execute: vi.fn(() => new Promise<void>((r) => { finish = r; })) };
    const scheduler = new ImageScheduler(queue as any, worker as any);
    scheduler.wake();
    await vi.waitFor(() => expect(worker.execute).toHaveBeenCalledTimes(1));
    let drained = false;
    const drain = scheduler.stopAndDrain().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish(); await drain;
    expect(drained).toBe(true);
  });
});
