import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { EvalController } from './eval.controller';

const identity = { tenantId: 'server-tenant', userId: 'server-user' } as any;

describe('evaluation HTTP identity and cancellation boundary', () => {
  it('uses authenticated identity and explicit model fields, and removes the listener after success', async () => {
    const svc = { run: vi.fn().mockResolvedValue({ status: 'done' }) };
    const response = new EventEmitter();
    const controller = new EvalController(svc as any);
    await expect(controller.run(identity, { datasetId: 'ds', connectionId: 'connection', modelId: 'model', tenantId: 'forged', allowedToolNames: ['memory_save'] } as any, response as any)).resolves.toEqual({ status: 'done' });
    expect(svc.run).toHaveBeenCalledExactlyOnceWith({ tenantId: identity.tenantId, userId: identity.userId, datasetId: 'ds', connectionId: 'connection', modelId: 'model', signal: expect.any(AbortSignal) });
    expect(response.listenerCount('close')).toBe(0);
  });

  it('cancels a pending run on client disconnect and removes its listener on failure', async () => {
    const svc = { run: vi.fn(({ signal }: any) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))) };
    const response = new EventEmitter(); const controller = new EvalController(svc as any);
    const pending = controller.run(identity, { datasetId: 'ds', connectionId: 'connection' }, response as any);
    const rejected = expect(pending).rejects.toThrow(/取消/);
    response.emit('close'); await rejected;
    expect(response.listenerCount('close')).toBe(0);
  });

  it('does not pass a client-supplied tenant when creating a dataset', () => {
    const svc = { createDataset: vi.fn() }; const controller = new EvalController(svc as any);
    controller.create(identity, { name: 'safe', cases: [], tenantId: 'forged' } as any);
    expect(svc.createDataset).toHaveBeenCalledExactlyOnceWith({ name: 'safe', cases: [], description: undefined, tenantId: identity.tenantId });
  });
});
