import { describe, expect, it, vi } from 'vitest';
import { EmbeddingService } from './embedding.service';

describe('embedding cancellation', () => {
  it('does not start a canceled provider request', async () => {
    const provider = { name: 'test', dimensions: 2, embed: vi.fn() };
    const service = new EmbeddingService(provider as any); const ctrl = new AbortController(); ctrl.abort(new Error('canceled'));
    await expect(service.embedBatch(['source'], ctrl.signal)).rejects.toThrow('canceled');
    expect(provider.embed).not.toHaveBeenCalled();
  });

  it('forwards the signal and stops waiting when a provider ignores cancellation', async () => {
    const provider = { name: 'test', dimensions: 2, embed: vi.fn(() => new Promise<number[][]>(() => {})) };
    const service = new EmbeddingService(provider as any); const ctrl = new AbortController();
    const work = service.embed('source', ctrl.signal); const rejected = expect(work).rejects.toThrow('canceled');
    await vi.waitFor(() => expect(provider.embed).toHaveBeenCalledWith(['source'], ctrl.signal));
    ctrl.abort(new Error('canceled')); await rejected;
  });
});
