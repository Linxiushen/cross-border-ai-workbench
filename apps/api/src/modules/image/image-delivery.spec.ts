import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageService } from './image.service';
import { ImageExecutor } from './image.worker';
import { RoutingImageProvider } from './providers/routing.provider';
import { ImageJobQueue } from './image-job.queue';
import { ImageProviderTerminalError } from './providers/image-provider.interface';

const lease = { id: 'job', token: 'lease-token' };
const running = (overrides: Record<string, unknown> = {}) => ({ id: 'job', tenantId: 't', userId: 'u', status: 'running', featureCode: 'v03_compose_scene', inputs: {}, creditHoldId: 'hold', providerName: 'linkfox', providerTaskId: null, leaseToken: lease.token, leaseUntil: new Date(Date.now() + 60_000), outputAssetIds: [], ...overrides });

describe('image delivery authorization and execution', () => {
  afterEach(() => { vi.useRealTimers(); });
  const fixture = () => {
    const prisma = { $transaction: vi.fn(), imageJob: { create: vi.fn().mockResolvedValue({ id: 'job', status: 'queued' }), update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }), findUnique: vi.fn(), findFirst: vi.fn() }, asset: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 'asset' }) }, creditHold: { findUnique: vi.fn().mockResolvedValue({ id: 'hold', status: 'held', amount: 25 }) }, tenant: { findUnique: vi.fn().mockResolvedValue(null) } };
    prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
    const billing = { getPricing: vi.fn().mockResolvedValue(1), createHold: vi.fn().mockResolvedValue({ holdId: 'hold' }), commitHold: vi.fn(), revertHold: vi.fn().mockResolvedValue(undefined) };
    const provider = { name: 'linkfox', capabilities: { maxConcurrency: 2, features: ['v03_compose_scene'] }, estimateSeconds: () => 180, validateRequest: vi.fn(), generate: vi.fn() };
    const projects = { assertTaskAccess: vi.fn().mockResolvedValue({ id: 'task', status: 'ready', project: { sourceAssetIds: [] } }), createTaskImageJob: vi.fn(async (_tenantId, _userId, _taskId, data) => prisma.imageJob.create({ data })), attachGeneratedAssets: vi.fn() };
    const scheduler = { wake: vi.fn() };
    const queue = new ImageJobQueue(prisma as any, provider as any);
    return { prisma, billing, provider, projects, scheduler, queue, service: new ImageService(prisma as any, billing as any, scheduler as any, provider as any, projects as any) };
  };

  it('rejects task ownership and provider configuration before creating a job/hold', async () => {
    const f = fixture();
    f.projects.assertTaskAccess.mockRejectedValue(new Error('not owned'));
    await expect(f.service.createJob('t', 'u', { taskId: 'task', featureCode: 'v03_compose_scene', inputs: {} })).rejects.toThrow('not owned');
    expect(f.prisma.imageJob.create).not.toHaveBeenCalled();
    const g = fixture();
    g.provider.validateRequest.mockImplementation(() => { throw new Error('not configured'); });
    await expect(g.service.createJob('t', 'u', { featureCode: 'v03_compose_scene', inputs: {} })).rejects.toThrow('not configured');
    expect(g.billing.createHold).not.toHaveBeenCalled();
  });

  it('rejects foreign URLs and count bypass in inputs', async () => {
    const f = fixture();
    await expect(f.service.createJob('t', 'u', { featureCode: 'v03_compose_scene', inputs: { sourceImageUrls: ['https://foreign.example/a.png'] } })).rejects.toThrow('本人');
    await expect(f.service.createJob('t', 'u', { featureCode: 'v03_compose_scene', inputs: { count: 1000 } })).rejects.toThrow('1–12');
    expect(f.billing.createHold).not.toHaveBeenCalled();
  });

  it('strips spoofed task linkage and records failed holds without dispatching', async () => {
    const f = fixture();
    f.billing.createHold.mockRejectedValue(new Error('insufficient'));
    await expect(f.service.createJob('t', 'u', { featureCode: 'v03_compose_scene', inputs: { _workstationTaskId: 'victim' } })).rejects.toThrow('insufficient');
    expect(f.prisma.imageJob.create.mock.calls[0][0].data.inputs).not.toHaveProperty('_workstationTaskId');
    expect(f.prisma.imageJob.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }));
    expect(f.scheduler.wake).not.toHaveBeenCalled();
  });

  it('claims queued jobs once and persists provider task ID before outputs', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValueOnce(running({ inputs: { _workstationTaskId: 'task' } })).mockResolvedValue(running({ status: 'done' }));
    f.provider.generate.mockImplementation(async (request) => { await request.onSubmitted('123', 'linkfox'); return { outputs: [{ url: 'https://cdn.example/a.png', width: 10, height: 10, mimeType: 'image/png' }], modelInfo: { provider: 'linkfox' } }; });
    const storage = { buildKey: () => 'key', mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', mimeType: 'image/png', size: 100 }) };
    const executor = new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue);
    await executor.execute('job', lease);
    await executor.execute('job', lease);
    expect(f.provider.generate).toHaveBeenCalledTimes(1);
    expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ leaseToken: lease.token, status: 'running' }), data: { providerTaskId: '123', providerName: 'linkfox', submissionState: 'accepted' } }));
    expect(f.projects.attachGeneratedAssets).toHaveBeenCalledWith({ tenantId: 't', userId: 'u', taskId: 'task', sourceJobId: 'job', assetIds: ['asset'] });
    expect(f.billing.commitHold).toHaveBeenCalledTimes(1);
  });

  const generated = { outputs: [{ url: 'https://cdn.example/a.png', width: 10, height: 10, mimeType: 'image/png', metadata: { sourceExpiresInHours: 8, temporarySource: true } }], modelInfo: { provider: 'linkfox' } };
  const queuedJob = running({ providerTaskId: '123' });

  it('keeps generated outputs done and never refunds when a secondary billing-status write fails', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(queuedJob);
    f.provider.generate.mockResolvedValue(generated);
    f.billing.commitHold.mockRejectedValueOnce(new Error('Billing unavailable'));
    f.prisma.imageJob.updateMany.mockImplementation(async ({ data }) => {
      if (data.errorCode === 'BILLING_RECONCILIATION_REQUIRED') throw new Error('Status write unavailable');
      return { count: 1 };
    });
    const storage = { buildKey: () => 'key', mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', mimeType: 'image/png', size: 100 }) };
    await new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.prisma.imageJob.updateMany.mock.calls.some(([query]) => query.data.status === 'done')).toBe(true);
    expect(f.prisma.imageJob.updateMany.mock.calls.some(([query]) => query.data.status === 'failed')).toBe(false);
    expect(f.billing.revertHold).not.toHaveBeenCalled();
    expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'job', status: 'done' }, data: expect.objectContaining({ errorCode: 'DELIVERY_RECONCILIATION_REQUIRED' }) }));
  });

  it('marks temporary-only output degraded with its expiry instead of claiming permanent storage', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(queuedJob);
    f.provider.generate.mockResolvedValue(generated);
    const storage = { buildKey: () => 'key', mirrorFromUrl: vi.fn().mockRejectedValue(new Error('Object storage unavailable')) };
    await new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.prisma.asset.create.mock.calls[0][0].data).toMatchObject({ cdnUrl: generated.outputs[0].url, metadata: { degraded: true, temporarySource: true, storageStatus: 'external_only', sourceExpiresInHours: 8 } });
    expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ errorCode: 'STORAGE_MIRROR_DEGRADED', errorMsg: expect.stringContaining('未永久归档') }) }));
  });

  it('does not charge an already committed hold when restoring an accepted provider task', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(queuedJob);
    f.prisma.creditHold.findUnique.mockResolvedValue({ id: 'hold', status: 'committed' });
    f.provider.generate.mockResolvedValue(generated);
    const storage = { buildKey: () => 'key', mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', mimeType: 'image/png', size: 100 }) };
    await new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.provider.generate).toHaveBeenCalledWith(expect.objectContaining({ providerTaskId: '123' }));
    expect(f.billing.commitHold).not.toHaveBeenCalled();
    expect(f.billing.revertHold).not.toHaveBeenCalled();
  });

  it('reconciliation claims an owned failed task once, retains the handle and paid hold, and never submits generation', async () => {
    const f = fixture();
    const stored = { ...queuedJob, status: 'failed', providerName: 'linkfox', inputs: { count: 2 } };
    f.prisma.imageJob.findFirst.mockImplementation(async ({ where }) => where.tenantId === stored.tenantId && where.userId === stored.userId ? { ...stored } : null);
    f.prisma.imageJob.updateMany.mockImplementation(async ({ where, data }) => {
      if (stored.status !== where.status) return { count: 0 };
      Object.assign(stored, data);
      return { count: 1 };
    });
    f.prisma.creditHold.findUnique.mockResolvedValue({ id: 'hold', status: 'committed' });
    const results = await Promise.allSettled([f.service.reconcile('t', 'u', 'job'), f.service.reconcile('t', 'u', 'job')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'fulfilled')).toMatchObject({ value: { providerTaskId: '123', resubmitted: false } });
    expect(f.provider.validateRequest).toHaveBeenCalledWith(expect.objectContaining({ providerTaskId: '123' }));
    expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.billing.createHold).not.toHaveBeenCalled();
    expect(f.scheduler.wake).toHaveBeenCalledTimes(1);
    await expect(f.service.reconcile('t', 'different-owner', 'job')).rejects.toThrow('不存在');
    expect(f.prisma.imageJob.findFirst).toHaveBeenCalledWith({ where: { id: 'job', tenantId: 't', userId: 'different-owner' } });
  });

  it('never invokes a mock provider through the real routing path, including direct generate calls', async () => {
    const mock = { name: 'mock', capabilities: { features: ['v03_compose_scene'], maxConcurrency: 1 }, generate: vi.fn(), estimateSeconds: () => 1 };
    const router = new RoutingImageProvider([mock as any]);
    await expect(router.generate({ jobId: 'job', featureCode: 'v03_compose_scene', inputs: {} })).rejects.toThrow('演示占位图');
    expect(mock.generate).not.toHaveBeenCalled();
  });

  it('releases a newly created hold when its job linkage cannot be saved before dispatch', async () => {
    const f = fixture();
    f.prisma.imageJob.update.mockRejectedValueOnce(new Error('Link write failed')).mockResolvedValueOnce({});
    await expect(f.service.createJob('t', 'u', { featureCode: 'v03_compose_scene', inputs: {} })).rejects.toThrow('Link write failed');
    expect(f.billing.revertHold).toHaveBeenCalledWith('hold', 'job_dispatch_failed');
    expect(f.scheduler.wake).not.toHaveBeenCalled();
  });

  const candidate = (name: string, ok: boolean) => ({ name, capabilities: { features: ['v03_compose_scene'], maxConcurrency: 1 }, healthCheck: vi.fn(async () => ({ ok })), validateRequest: vi.fn(), generate: vi.fn().mockResolvedValue(generated), estimateSeconds: () => 10 });
  const routeRequest = { jobId: 'job', featureCode: 'v03_compose_scene' as const, inputs: {} };

  it('selects a configured healthy secondary provider before submission in both preflight and generation', async () => {
    const first = candidate('unconfigured', false);
    const second = candidate('configured', true);
    const router = new RoutingImageProvider([first as any, second as any]);
    await router.validateRequest(routeRequest);
    await router.generate(routeRequest);
    expect(first.generate).not.toHaveBeenCalled();
    expect(first.validateRequest).not.toHaveBeenCalled();
    expect(second.validateRequest).toHaveBeenCalledTimes(2);
    expect(second.generate).toHaveBeenCalledExactlyOnceWith(routeRequest);
  });

  it('never switches providers after a submitted generation fails', async () => {
    const first = candidate('first', true);
    const second = candidate('second', true);
    first.generate.mockRejectedValueOnce(new Error('Unknown vendor outcome after POST'));
    const router = new RoutingImageProvider([first as any, second as any]);
    await expect(router.generate(routeRequest)).rejects.toThrow('Unknown vendor outcome');
    expect(first.generate).toHaveBeenCalledOnce();
    expect(second.generate).not.toHaveBeenCalled();
  });

  it('restores a handle only through its recorded owner and never routes it to a healthy alternative', async () => {
    const first = candidate('other', true);
    const owner = candidate('linkfox', true);
    const router = new RoutingImageProvider([first as any, owner as any]);
    await router.generate({ ...routeRequest, providerTaskId: '123', providerName: 'linkfox' });
    expect(first.generate).not.toHaveBeenCalled();
    expect(owner.generate).toHaveBeenCalledWith(expect.objectContaining({ providerTaskId: '123', providerName: 'linkfox' }));
    owner.healthCheck.mockResolvedValueOnce({ ok: false });
    await expect(router.generate({ ...routeRequest, providerTaskId: '123', providerName: 'linkfox' })).rejects.toThrow('原任务供应商');
    await expect(router.generate({ ...routeRequest, providerTaskId: '123' })).rejects.toThrow('必须明确原供应商');
    expect(first.generate).not.toHaveBeenCalled();
    expect(owner.generate).toHaveBeenCalledOnce();
  });

  it('charges only delivered units for a partially successful per-image request', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue({ ...queuedJob, inputs: { count: 2 } });
    f.prisma.creditHold.findUnique.mockResolvedValue({ id: 'hold', status: 'held', amount: 50 });
    f.provider.generate.mockResolvedValue(generated); // One success out of two requested.
    const storage = { buildKey: () => 'key', mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', mimeType: 'image/png', size: 100 }) };
    await new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.billing.commitHold).toHaveBeenCalledExactlyOnceWith('hold', 25);
    expect(f.billing.revertHold).not.toHaveBeenCalled();
  });

  it('never submits or refunds with an expired/reassigned lease', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(running({ leaseToken: 'other-token' }));
    const worker = new ImageExecutor(f.prisma as any, f.billing as any, {} as any, f.provider as any, f.projects as any, f.queue);
    await worker.execute('job', lease);
    expect(f.provider.generate).not.toHaveBeenCalled();
    f.prisma.imageJob.findUnique.mockResolvedValue(running());
    f.prisma.imageJob.updateMany.mockResolvedValue({ count: 0 });
    await worker.execute('job', lease);
    expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.billing.revertHold).not.toHaveBeenCalled();
  });

  it('preserves holds on an unknown POST outcome and a recoverable accepted task', async () => {
    for (const id of [null, '123']) {
      const f = fixture();
      f.prisma.imageJob.findUnique.mockResolvedValue(running({ providerTaskId: id }));
      f.provider.generate.mockRejectedValue(new Error('Network disconnected'));
      await new ImageExecutor(f.prisma as any, f.billing as any, {} as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
      expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'failed', errorCode: id ? 'IMAGE_RECOVERY_REQUIRED' : 'IMAGE_SUBMISSION_UNKNOWN' }) }));
      expect(f.billing.revertHold).not.toHaveBeenCalled();
      expect(f.billing.commitHold).not.toHaveBeenCalled();
    }
  });

  it('releases a hold only on a verified terminal provider failure', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(running({ providerTaskId: '123' }));
    f.provider.generate.mockRejectedValue(new ImageProviderTerminalError('Known failed'));
    await new ImageExecutor(f.prisma as any, f.billing as any, {} as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.billing.revertHold).toHaveBeenCalledExactlyOnceWith('hold', 'job_failed');
    expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ errorCode: 'PROVIDER_TASK_FAILED' }) }));
  });

  it('fences all output inserts and preserves the hold when the delivery transaction fails', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(running({ providerTaskId: '123' }));
    f.provider.generate.mockResolvedValue(generated);
    const storage = { mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', size: 100 }) };
    f.prisma.$transaction.mockRejectedValueOnce(new Error('Database transaction rolled back'));
    await new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    expect(f.prisma.asset.create).not.toHaveBeenCalled();
    expect(f.billing.revertHold).not.toHaveBeenCalled();
    expect(f.prisma.imageJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ errorCode: 'IMAGE_RECOVERY_REQUIRED' }) }));
  });

  it('aborts polling when the heartbeat loses ownership without refunding or overwriting the job', async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(running({ providerTaskId: '123' }));
    vi.spyOn(f.queue, 'renew').mockResolvedValue(false);
    f.provider.generate.mockImplementation(async ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Lease canceled')), { once: true })));
    const execution = new ImageExecutor(f.prisma as any, f.billing as any, {} as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    await vi.advanceTimersByTimeAsync(15_000);
    await execution;
    expect(f.queue.renew).toHaveBeenCalledExactlyOnceWith(lease);
    expect(f.prisma.asset.create).not.toHaveBeenCalled();
    expect(f.prisma.imageJob.updateMany.mock.calls.some(([query]) => ['failed', 'done'].includes(query.data.status))).toBe(false);
    expect(f.billing.revertHold).not.toHaveBeenCalled();
  });

  it('keeps done pending until both billing and task attachment finish', async () => {
    const f = fixture();
    f.prisma.imageJob.findUnique.mockResolvedValue(running({ providerTaskId: '123', inputs: { _workstationTaskId: 'task' } }));
    f.provider.generate.mockResolvedValue(generated);
    let releaseAttachment!: () => void;
    let attachmentStarted!: () => void;
    const attaching = new Promise<void>((resolve) => { attachmentStarted = resolve; });
    f.projects.attachGeneratedAssets.mockImplementation(async () => { attachmentStarted(); await new Promise<void>((resolve) => { releaseAttachment = resolve; }); });
    const storage = { mirrorFromUrl: vi.fn().mockResolvedValue({ publicUrl: 'https://own.example/a.png', s3Uri: 's3://bucket/a', size: 100 }) };
    const executing = new ImageExecutor(f.prisma as any, f.billing as any, storage as any, f.provider as any, f.projects as any, f.queue).execute('job', lease);
    await attaching;
    expect(f.billing.commitHold).toHaveBeenCalledTimes(1);
    expect(f.prisma.imageJob.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ status: 'done', errorCode: 'IMAGE_DELIVERY_PENDING' });
    releaseAttachment();
    await executing;
    expect(f.prisma.imageJob.updateMany.mock.calls.at(-1)?.[0]).toEqual({ where: { id: 'job', status: 'done' }, data: { errorCode: null, errorMsg: null } });
  });
});
