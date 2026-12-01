import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkstationProjectsService } from './workstation-projects.service';

function fixture() {
  const task = { id: 'task-1', tenantId: 'tenant-1', userId: 'user-1', agentRunId: 'run-1', conversationId: 'conversation-1', runToken: 'secret-token', version: 4, status: 'review', error: null, updatedAt: new Date(), project: { version: 2 } };
  const job = { id: 'job-1', status: 'failed', featureCode: 'v03_compose_scene', providerName: 'linkfox', providerTaskId: '9223372036854775801', queuedAt: new Date(), startedAt: null, finishedAt: null, errorCode: 'PROVIDER_ERROR', outputAssetIds: ['asset-1', 'asset-2', 'wrong-job-asset'] };
  const db: any = {
    $queryRaw: vi.fn(async (query: any) => query.strings.join('').includes('clock_timestamp') ? [{ now: new Date() }] : [{ activeRunId: 'run-1', activeRunLeaseUntil: new Date(Date.now() + 60_000) }]),
    agentRunLease: { findFirst: vi.fn().mockResolvedValue({ id: 'run-1' }) },
    workstationTask: { findFirst: vi.fn().mockResolvedValue(task), updateMany: vi.fn(async ({ data }: any) => { Object.assign(task, data); return { count: 1 }; }) },
    imageJob: { findMany: vi.fn().mockResolvedValue([job]), findFirst: vi.fn().mockResolvedValue(null) },
    asset: { findMany: vi.fn().mockResolvedValue([
      { id: 'asset-1', sourceJobId: job.id, storageUrl: 's3://archive/permanent.png', metadata: { storageStatus: 'mirrored', temporarySource: false, originalUrl: 'https://vendor.invalid/?signature=secret' } },
      { id: 'asset-2', sourceJobId: job.id, storageUrl: 'https://vendor.invalid/?signature=secret', metadata: { temporarySource: true, storageStatus: 'external_only' } },
      { id: 'wrong-job-asset', sourceJobId: 'another-job', storageUrl: 's3://archive/wrong.png', metadata: { storageStatus: 'mirrored' } },
    ]) },
  };
  db.$transaction = async (operation: any) => operation(db);
  return { db, task, job, service: new WorkstationProjectsService(db as any) };
}

const originalProvider = process.env.IMAGE_PROVIDER;
afterEach(() => { if (originalProvider === undefined) delete process.env.IMAGE_PROVIDER; else process.env.IMAGE_PROVIDER = originalProvider; });

describe('Workstation lightweight activity', () => {
  it('checks task and project ownership before reading jobs or assets', async () => {
    const { db, service } = fixture();
    db.workstationTask.findFirst.mockResolvedValueOnce(null);
    await expect(service.getTaskActivity('tenant-1', 'user-1', 'task-1')).rejects.toThrow('任务不存在');
    expect(db.workstationTask.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'task-1', tenantId: 'tenant-1', userId: 'user-1', project: { tenantId: 'tenant-1', userId: 'user-1' } } }));
    expect(db.imageJob.findMany).not.toHaveBeenCalled();
    expect(db.asset.findMany).not.toHaveBeenCalled();
  });

  it('returns owned output counts and archival truth without large or sensitive fields', async () => {
    process.env.IMAGE_PROVIDER = 'linkfox';
    const { db, service } = fixture();
    const result = await service.getTaskActivity('tenant-1', 'user-1', 'task-1');
    expect(result).toMatchObject({ taskId: 'task-1', taskVersion: 4, projectVersion: 2, hasActiveImages: false, hasMoreImageJobs: false });
    expect(result.imageJobs[0]).toMatchObject({ outputCount: 2, archivedCount: 1, canReconcile: false, providerTaskId: '9223372036854775801' });
    expect(result.imageJobs[0]).not.toHaveProperty('outputAssetIds');
    expect(JSON.stringify(result)).not.toMatch(/signature|secret|originalUrl|artifact|inputs|facts/);
    expect(db.imageJob.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant-1', userId: 'user-1', inputs: { path: ['_workstationTaskId'], equals: 'task-1' } }, take: 21 }));
    expect(db.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant-1', userId: 'user-1', moderationStatus: 'passed' }) }));
  });

  it('keeps polling while older jobs run beyond the bounded recent page', async () => {
    const { db, job, service } = fixture();
    db.imageJob.findMany.mockResolvedValueOnce(Array.from({ length: 21 }, (_, index) => ({ ...job, id: `job-${index}`, outputAssetIds: [] })));
    db.imageJob.findFirst.mockResolvedValueOnce({ id: 'older-running' } as any);
    const result = await service.getTaskActivity('tenant-1', 'user-1', 'task-1');
    expect(result.imageJobs).toHaveLength(20);
    expect(result.hasMoreImageJobs).toBe(true);
    expect(result.hasActiveImages).toBe(true);
    expect(db.imageJob.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ status: { in: ['queued', 'running'] } }, { status: 'done', errorCode: 'IMAGE_DELIVERY_PENDING' }] }) }));
    expect(db.asset.findMany).not.toHaveBeenCalled();
  });

  it('never offers restore with an unknown upstream handle or a different configured provider', async () => {
    const { db, job, service } = fixture();
    process.env.IMAGE_PROVIDER = 'linkfox';
    db.imageJob.findMany.mockResolvedValueOnce([{ ...job, errorCode: 'IMAGE_SUBMISSION_UNKNOWN', providerTaskId: null }]);
    expect((await service.getTaskActivity('t', 'u', 'task-1')).imageJobs[0]).toMatchObject({ canReconcile: false, errorMsg: expect.stringContaining('不会重复生成') });
    process.env.IMAGE_PROVIDER = 'dashscope';
    expect((await service.getTaskActivity('t', 'u', 'task-1')).imageJobs[0].canReconcile).toBe(false);
  });

  it('offers querying the original accepted job only while no outputs have already been saved', async () => {
    const { db, job, service } = fixture();
    process.env.IMAGE_PROVIDER = 'linkfox';
    db.imageJob.findMany.mockResolvedValueOnce([{ ...job, outputAssetIds: [] }]);
    expect((await service.getTaskActivity('t', 'u', 'task-1')).imageJobs[0].canReconcile).toBe(true);
  });

  it('keeps synchronization active between persisted generation and task attachment', async () => {
    const { db, job, service } = fixture();
    db.imageJob.findMany.mockResolvedValueOnce([{ ...job, status: 'done', errorCode: 'IMAGE_DELIVERY_PENDING' }]);
    db.imageJob.findFirst.mockResolvedValueOnce({ id: job.id } as any);
    const result = await service.getTaskActivity('t', 'u', 'task-1');
    expect(result.hasActiveImages).toBe(true);
    expect(result.imageJobs[0]).toMatchObject({ status: 'done', canReconcile: false, errorMsg: expect.stringContaining('正在结算') });
  });

  it('recovers a dead running task during lightweight polling without exposing execution fences', async () => {
    const { db, task, service } = fixture();
    task.status = 'running';
    db.agentRunLease.findFirst.mockResolvedValue(null);
    const activity = await service.getTaskActivity('tenant-1', 'user-1', task.id);
    expect(activity).toMatchObject({ status: 'failed', taskVersion: 5, error: expect.stringContaining('不会自动重放') });
    expect(JSON.stringify(activity)).not.toMatch(/secret-token|run-1|agentRunId|runToken/);
    expect(db.workstationTask.updateMany).toHaveBeenCalledOnce();
  });

  it('keeps another process’s live running task while polling', async () => {
    const { db, task, service } = fixture();
    task.status = 'running';
    expect(await service.getTaskActivity('tenant-1', 'user-1', task.id)).toMatchObject({ status: 'running', taskVersion: 4 });
    expect(db.workstationTask.updateMany).not.toHaveBeenCalled();
  });
});
