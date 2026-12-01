import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSearchService } from './web-search.service';

const item = { title: 'A real result', url: 'https://source.example/result', snippet: 'Original evidence' };
function setup() {
  const request = vi.fn();
  const provider = { name: 'tavily' as const, isConfigured: () => true, search: vi.fn().mockResolvedValue([item]) };
  const service = new WebSearchService({ request } as any); service.setProvider(provider);
  return { service, provider, request };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('search transport, cancellation and bounded cache', () => {
  it('does not mutate future evidence when a caller changes its returned result', async () => {
    const { service, provider } = setup();
    const first = await service.search('market'); first.results[0].snippet = 'corrupted';
    const second = await service.search('market'); second.results.length = 0;
    expect((await service.search('market')).results[0].snippet).toBe('Original evidence');
    expect(provider.search).toHaveBeenCalledTimes(1);
  });

  it('evicts old search entries instead of growing for the process lifetime', async () => {
    const { service, provider } = setup();
    for (let i = 0; i < 129; i++) await service.search(`market-${i}`);
    await service.search('market-128');
    expect(provider.search).toHaveBeenCalledTimes(129);
    await service.search('market-0');
    expect(provider.search).toHaveBeenCalledTimes(130);
  });

  it('does not cache a late old provider response after reconfiguration', async () => {
    const { service, provider } = setup();
    let finish!: (value: any) => void;
    provider.search.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    const old = service.search('market');
    await vi.waitFor(() => expect(provider.search).toHaveBeenCalledTimes(1));
    const next = { name: 'tavily' as const, isConfigured: () => true, search: vi.fn().mockResolvedValue([{ ...item, snippet: 'new provider' }]) };
    service.setProvider(next); finish([item]); await old;
    expect((await service.search('market')).results[0].snippet).toBe('new provider');
    expect(next.search).toHaveBeenCalledTimes(1);
  });

  it('cancels noncooperative search without turning cancellation into an empty result', async () => {
    const { service, provider } = setup();
    const ctrl = new AbortController();
    provider.search.mockImplementation(() => new Promise(() => {}));
    const result = service.search('market', { signal: ctrl.signal });
    await vi.waitFor(() => expect(provider.search).toHaveBeenCalledTimes(1));
    ctrl.abort(new Error('agent canceled'));
    await expect(result).rejects.toThrow('agent canceled');
  });

  it('uses the DNS-pinned transport and revalidates content redirects', async () => {
    const { service, request } = setup();
    request.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/article' } }))
      .mockResolvedValueOnce(new Response('<html><title>Article</title><body><main>Useful source content for product research.</main></body></html>'));
    expect(await service.fetchAndExtract('https://source.example/start')).toMatchObject({ title: 'Article' });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [, options] of request.mock.calls) expect(options).toMatchObject({ publicOnly: true, redirect: 'manual', maxResponseBytes: 5 * 1024 * 1024 });
  });

  it('bounds chunked multibyte page bytes and cancels the response', async () => {
    const { service, request } = setup();
    let sent = 0;
    const cancel = vi.fn();
    request.mockResolvedValue(new Response(new ReadableStream({ pull(controller) { sent++; controller.enqueue(new Uint8Array(1024 * 1024)); }, cancel })));
    const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
    expect(await service.fetchAndExtract('https://source.example/large')).toBeNull();
    expect(sent).toBeLessThanOrEqual(7);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
