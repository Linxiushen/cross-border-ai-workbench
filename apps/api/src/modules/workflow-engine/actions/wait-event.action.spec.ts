import { describe, expect, it, vi } from 'vitest';
import { WaitEventAction } from './wait-event.action';
import { WorkflowError } from '../retry/errors';

function setup() {
  const bus = {
    createWaitToken: vi.fn().mockResolvedValue({ id: 'token', createdAt: new Date() }),
    waitFor: vi.fn().mockResolvedValue({ kind: 'event', eventKey: 'approval', payload: { approved: true } }),
    resolveWaitToken: vi.fn().mockResolvedValue({}),
  };
  const prisma = { workflowRun: { update: vi.fn().mockResolvedValue({}), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };
  const ctx = { tenantId: 'tenant', userId: 'user', runId: 'run', nodeId: 'node', upstream: {}, runInputs: {}, services: { signalBus: bus, prisma } };
  return { bus, prisma, ctx, action: new WaitEventAction() };
}

describe('workflow wait token lifecycle', () => {
  it('resolves cancellation once without rewriting it as timeout', async () => {
    const { bus, ctx, action } = setup();
    bus.waitFor.mockResolvedValue({ kind: 'cancel', eventKey: null, payload: null } as any);
    await expect(action.execute({ eventKey: 'approval' }, ctx)).rejects.toMatchObject({ code: 'canceled' });
    expect(bus.resolveWaitToken).toHaveBeenCalledExactlyOnceWith('token', { canceled: true });
  });

  it('forwards the node deadline and never revives a finalized workflow run', async () => {
    const { bus, ctx, action, prisma } = setup();
    const ctrl = new AbortController();
    await action.execute({ eventKey: 'approval' }, { ...ctx, signal: ctrl.signal });
    expect(bus.waitFor).toHaveBeenCalledWith('run', ['event', 'cancel'], 300000, 'approval', ctrl.signal, expect.any(Date));
    expect(prisma.workflowRun.update).not.toHaveBeenCalled();
    expect(prisma.workflowRun.updateMany).toHaveBeenLastCalledWith({ where: { id: 'run', status: 'waiting' }, data: { status: 'running', waitingUntil: null } });
  });

  it('does not create a wait token for an already aborted action', async () => {
    const { bus, ctx, action } = setup();
    const ctrl = new AbortController();
    ctrl.abort(new WorkflowError('timeout', 'node timeout'));
    await expect(action.execute({ eventKey: 'approval' }, { ...ctx, signal: ctrl.signal })).rejects.toMatchObject({ code: 'timeout' });
    expect(bus.createWaitToken).not.toHaveBeenCalled();
  });

  it('releases a created token when the deadline expires during token creation', async () => {
    const { bus, ctx, action, prisma } = setup();
    const ctrl = new AbortController();
    bus.createWaitToken.mockImplementation(async () => { ctrl.abort(new WorkflowError('timeout', 'node timeout')); return { id: 'token', createdAt: new Date() }; });
    await expect(action.execute({ eventKey: 'approval' }, { ...ctx, signal: ctrl.signal })).rejects.toMatchObject({ code: 'timeout' });
    expect(bus.waitFor).not.toHaveBeenCalled();
    expect(bus.resolveWaitToken).toHaveBeenCalledTimes(1);
    expect(prisma.workflowRun.update).not.toHaveBeenCalled();
  });
});
