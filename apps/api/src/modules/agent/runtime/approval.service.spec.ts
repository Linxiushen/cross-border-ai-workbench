import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApprovalService } from './approval.service';

const fixture = (overrides: Record<string, unknown> = {}) => {
  const row: any = { id: 'approval-a', tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a', agentRunId: 'run-a', status: 'pending', expiresAt: new Date(Date.now() + 60_000), ...overrides };
  const run = { id: 'run-a', tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a', status: 'running', expiresAt: new Date(Date.now() + 60_000) };
  const conversation = { activeRunId: 'run-a', activeRunLeaseUntil: new Date(Date.now() + 60_000) };
  const clock = { now: () => new Date() };
  const prisma: any = { toolApprovalRequest: {
    findUnique: vi.fn(async () => ({ ...row })),
    findMany: vi.fn(async ({ where }: any) => row.tenantId === where.tenantId && (!where.userId || row.userId === where.userId) && row.status === where.status ? [{ ...row }] : []),
    create: vi.fn(async (_query: any) => ({ ...row })),
    updateMany: vi.fn(async ({ where, data }) => {
      if (where.id !== row.id || (where.tenantId && where.tenantId !== row.tenantId) || ('agentRunId' in where && where.agentRunId !== row.agentRunId) || (where.status && where.status !== row.status) || (where.expiresAt?.gt && row.expiresAt <= where.expiresAt.gt)) return { count: 0 };
      Object.assign(row, data); return { count: 1 };
    }),
  }, agentRunLease: { findFirst: vi.fn(async ({ where }: any) => Object.entries(where).every(([key, value]: any) => key === 'expiresAt' ? run.expiresAt > value.gt : (run as any)[key] === value) ? { id: run.id } : null) } };
  prisma.$queryRaw = vi.fn(async (query: any) => query.strings.join('').includes('clock_timestamp') ? [{ now: clock.now() }] : query.values.join('|') === 'conversation-a|tenant-a|user-a' ? [{ ...conversation }] : []);
  prisma.$transaction = async (operation: any) => operation(prisma);
  return { row, run, conversation, clock, prisma, service: new ApprovalService(prisma as any) };
};
const approve = { approvalId: 'approval-a', tenantId: 'tenant-a', decidedBy: 'user-a', status: 'approved' as const };
afterEach(() => { vi.useRealTimers(); });

describe('ApprovalService durable authorization', () => {
  it('returns the persisted expiry time with the newly created request', async () => {
    const { service, prisma } = fixture();
    const pending = await service.createPending({ tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a', agentRunId: 'run-a', toolName: 'mcp_write', toolUseId: 'tool-a', toolInput: { target: 'reviewed' } });
    expect(pending.approvalId).toBe('approval-a');
    expect(pending.expiresAt).toBe(prisma.toolApprovalRequest.create.mock.calls[0][0].data.expiresAt.toISOString());
  });
  it('rejects the same user under another tenant before any mutation', async () => {
    const { service, prisma } = fixture();
    await expect(service.decide({ ...approve, tenantId: 'tenant-b' })).rejects.toThrow(/not found/);
    expect(prisma.toolApprovalRequest.updateMany).not.toHaveBeenCalled();
  });
  it('permits only the request owner unless the guarded admin path authorizes tenant administration', async () => {
    const { service } = fixture();
    await expect(service.decide({ ...approve, decidedBy: 'other-user' })).rejects.toThrow(/not authorized/);
    expect(await service.decide({ ...approve, decidedBy: 'admin-a', allowTenantAdmin: true })).toEqual({ status: 'approved' });
  });
  it('expires an old request instead of granting late approval', async () => {
    const { service, row } = fixture({ expiresAt: new Date(Date.now() - 1) });
    await expect(service.decide(approve)).rejects.toThrow(/expired/);
    expect(row.status).toBe('expired');
  });
  it('accepts exactly one of concurrent approve/reject decisions', async () => {
    const { service, row } = fixture();
    const decisions = await Promise.allSettled([service.decide(approve), service.decide({ ...approve, status: 'rejected' })]);
    expect(decisions.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(decisions.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(['approved', 'rejected']).toContain(row.status);
  });
  it('observes approval that arrived before the runtime registered its waiter', async () => {
    const { service } = fixture({ status: 'approved', decisionNote: 'Reviewed' });
    await expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).resolves.toEqual({ status: 'approved', note: 'Reviewed' });
  });
  it('reconciles a decision made on another server instance', async () => {
    vi.useFakeTimers();
    const { service, row } = fixture();
    const pending = service.waitFor('approval-a', undefined, undefined, 'run-a');
    await vi.advanceTimersByTimeAsync(1);
    row.status = 'rejected'; row.decisionNote = 'Not this action';
    await vi.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toEqual({ status: 'rejected', note: 'Not this action' });
    expect(vi.getTimerCount()).toBe(0);
  });
  it('cancels the waiter, expires the request and removes all timers', async () => {
    vi.useFakeTimers();
    const { service, row } = fixture();
    const ctrl = new AbortController();
    const pending = service.waitFor('approval-a', undefined, ctrl.signal, 'run-a');
    const rejected = expect(pending).rejects.toThrow(/cancelled/);
    ctrl.abort();
    await rejected;
    expect(row.status).toBe('expired');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('fails closed when the approval store is unavailable', async () => {
    const { service, prisma } = fixture();
    prisma.toolApprovalRequest.findUnique.mockRejectedValue(new Error('db unavailable'));
    await expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).rejects.toThrow(/state_unavailable/);
  });

  it('requires an execution identity before creating or consuming approval', async () => {
    const { service, prisma } = fixture();
    await expect(service.createPending({ tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a', toolName: 'write', toolUseId: 'use-a', toolInput: {} })).rejects.toThrow('agent_run_not_active');
    await expect(service.waitFor('approval-a')).rejects.toThrow('agent_run_not_active');
    expect(prisma.toolApprovalRequest.create).not.toHaveBeenCalled();
  });

  it.each(['pending', 'approved'])('does not replay %s approval after the original execution is lost', async (status) => {
    const { service, row, run } = fixture({ status });
    run.expiresAt = new Date(0);
    await expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).rejects.toThrow('agent_run_not_active');
    expect(row.status).toBe(status === 'pending' ? 'expired' : 'approved');
  });

  it('will not let a replacement run consume another run’s persisted approval', async () => {
    const { service, row } = fixture({ status: 'approved' });
    await expect(service.waitFor('approval-a', undefined, undefined, 'replacement-run')).rejects.toThrow('agent_run_not_active');
    expect(row.status).toBe('approved');
  });

  it('commits orphan expiry when a late decision is refused', async () => {
    const { service, row, conversation } = fixture();
    conversation.activeRunId = 'replacement-run';
    await expect(service.decide(approve)).rejects.toThrow('执行已中断');
    expect(row.status).toBe('expired');
  });

  it('lists another process’s live pending approval but hides and expires legacy orphans', async () => {
    const { service, row, run } = fixture();
    expect(await service.listPendingForConversation('tenant-a', 'user-a', 'conversation-a')).toHaveLength(1);
    run.status = 'interrupted';
    expect(await service.listPendingForConversation('tenant-a', 'user-a', 'conversation-a')).toEqual([]);
    expect(row.status).toBe('expired');
    row.status = 'pending'; row.agentRunId = null;
    expect(await service.listPendingForTenant('tenant-a')).toEqual([]);
    expect(row.status).toBe('expired');
  });

  it('does not expire a live approval when the lease database cannot be checked', async () => {
    const { service, row, prisma } = fixture();
    prisma.$queryRaw.mockRejectedValue(new Error('database unavailable'));
    await expect(service.decide(approve)).rejects.toThrow('database unavailable');
    expect(row.status).toBe('pending');
    await expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).rejects.toThrow('approval_state_unavailable');
    expect(row.status).toBe('pending');
  });

  it('settles and expires only locally owned waiters on shutdown', async () => {
    vi.useFakeTimers();
    const { service, row, prisma } = fixture();
    const waiting = expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).rejects.toThrow('approval_runtime_stopped');
    await vi.advanceTimersByTimeAsync(1);
    await service.onModuleDestroy();
    await waiting;
    expect(row.status).toBe('expired');
    expect(prisma.toolApprovalRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'approval-a', agentRunId: 'run-a', status: 'pending' }, data: { status: 'expired' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('creates expiry from the database clock even when an app node clock lags', async () => {
    const { service, clock, run, conversation, prisma } = fixture();
    const now = new Date(Date.now() + 3_600_000);
    clock.now = () => now;
    run.expiresAt = conversation.activeRunLeaseUntil = new Date(now.getTime() + 60_000);
    const result = await service.createPending({ tenantId: 'tenant-a', userId: 'user-a', conversationId: 'conversation-a', agentRunId: 'run-a', toolName: 'write', toolUseId: 'use-a', toolInput: {}, timeoutMs: 30_000 });
    expect(result.expiresAt).toBe(new Date(now.getTime() + 30_000).toISOString());
    expect(prisma.toolApprovalRequest.create.mock.calls[0][0].data.agentRunId).toBe('run-a');
  });

  it('uses database time for approval decisions and persisted consumption despite app clock skew', async () => {
    const { service, row, clock } = fixture();
    const now = new Date(Date.now() - 3_600_000);
    clock.now = () => now;
    row.expiresAt = new Date(now.getTime() + 60_000); // Already past according to the app node.
    await expect(service.decide(approve)).resolves.toEqual({ status: 'approved' });
    await expect(service.waitFor('approval-a', undefined, undefined, 'run-a')).resolves.toEqual({ status: 'approved' });
  });

  it('immediately reconciles a local decision racing an in-flight poll', async () => {
    vi.useFakeTimers();
    const { service, row, prisma } = fixture();
    let finishRead!: (row: any) => void;
    const original = { ...row };
    prisma.toolApprovalRequest.findUnique.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    const pending = service.waitFor('approval-a', undefined, undefined, 'run-a');
    await service.decide(approve);
    finishRead(original);
    await expect(pending).resolves.toEqual({ status: 'approved' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
