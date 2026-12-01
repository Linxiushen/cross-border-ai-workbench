import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { RagController } from './rag.controller';

const user = { tenantId: 'authenticated-tenant', userId: 'authenticated-user' } as any;

describe('knowledge HTTP execution boundary', () => {
  it('uses the authenticated owner and does not expose internal document IDs as client idempotency keys', async () => {
    const rag = { ingest: vi.fn().mockResolvedValue({ docId: 'new', chunkCount: 1 }) };
    const response = new EventEmitter(); const controller = new RagController(rag as any);
    await controller.ingest(user, { title: 'Knowledge', text: 'Source text', tenantId: 'forged', userId: 'forged', docId: 'forged' } as any, response as any);
    expect(rag.ingest).toHaveBeenCalledWith(expect.objectContaining({ tenantId: user.tenantId, userId: user.userId, signal: expect.any(AbortSignal) }));
    expect(rag.ingest.mock.calls[0][0]).not.toHaveProperty('docId');
    expect(response.listenerCount('close')).toBe(0);
  });

  it.each(['ingest', 'retrieve'] as const)('cancels %s on disconnect and detaches the listener after failure', async (method) => {
    const pending = vi.fn(({ signal }: any) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
    const controller = new RagController({ [method]: pending } as any); const response = new EventEmitter();
    const work = controller[method](user, { title: 'Knowledge', text: 'Source text', query: 'query' }, response as any);
    const rejected = expect(work).rejects.toThrow(/取消/);
    response.emit('close'); await rejected;
    expect(response.listenerCount('close')).toBe(0);
  });
});
