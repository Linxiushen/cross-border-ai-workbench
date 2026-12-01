import { afterEach, describe, expect, it, vi } from 'vitest';
import { readResponseBytes, requestPublicHttp } from './public-http';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('public content HTTP', () => {
  it('retains the exact signed query and forbids private model allowlist inheritance', async () => {
    const http = { request: vi.fn().mockResolvedValue(new Response('ok')) };
    await requestPublicHttp(http as any, 'https://example.com/a?sig=x%20y&z=%2f&z=2');
    expect(http.request).toHaveBeenCalledWith('https://example.com/a', expect.objectContaining({
      query: '?sig=x%20y&z=%2f&z=2', publicOnly: true, redirect: 'manual',
    }));
  });

  it('does not follow a redirect for requests carrying API side effects', async () => {
    const cancel = vi.fn();
    const http = { request: vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 307, headers: { location: 'http://127.0.0.1/admin' } })) };
    await expect(requestPublicHttp(http as any, 'https://example.com/api', { method: 'POST', body: '{}' })).rejects.toThrow(/redirect/i);
    expect(http.request).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('revalidates each content redirect and drops cross-origin credentials', async () => {
    const cancel = vi.fn();
    const http = { request: vi.fn()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 302, headers: { location: 'https://cdn.example/image?sig=next' } }))
      .mockResolvedValueOnce(new Response('image')) };
    await requestPublicHttp(http as any, 'https://example.com/image', {
      maxRedirects: 3, headers: { Authorization: 'Bearer SECRET', 'X-Api-Key': 'SECRET', Accept: 'image/*', 'User-Agent': 'Test' },
    });
    expect(http.request).toHaveBeenNthCalledWith(2, 'https://cdn.example/image', expect.objectContaining({
      publicOnly: true, query: '?sig=next', headers: { Accept: 'image/*', 'User-Agent': 'Test' },
    }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('limits redirects and shares the total deadline across hops', async () => {
    vi.useFakeTimers();
    const http = { request: vi.fn().mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 10);
      return new Response(null, { status: 301, headers: { location: '/again' } });
    }) };
    await expect(requestPublicHttp(http as any, 'https://example.com/a', { timeoutMs: 25, maxRedirects: 3 })).rejects.toThrow(/time/i);
    expect(http.request.mock.calls.map((call) => call[1].timeoutMs)).toEqual([25, 15, 5]);
  });

  it.each(['https://user:pass@example.com/a', 'https://example.com/a#fragment'])('rejects embedded credentials/fragments: %s', async (url) => {
    const http = { request: vi.fn() };
    await expect(requestPublicHttp(http as any, url)).rejects.toThrow();
    expect(http.request).not.toHaveBeenCalled();
  });

  it('does not swallow transport rejection on a private redirected destination', async () => {
    const http = { request: vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
      .mockRejectedValueOnce(new Error('private destination blocked')) };
    await expect(requestPublicHttp(http as any, 'https://example.com/image', { maxRedirects: 3 })).rejects.toThrow(/private/);
    expect(http.request).toHaveBeenNthCalledWith(2, 'http://127.0.0.1/private', expect.objectContaining({ publicOnly: true }));
  });
});

describe('bounded response bytes', () => {
  it('cancels a stalled body read when its parent is aborted', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel }, { highWaterMark: 0 });
    const controller = new AbortController();
    const result = readResponseBytes(new Response(body), 10, controller.signal);
    const rejected = expect(result).rejects.toThrow('cancel fixture');
    controller.abort(new Error('cancel fixture'));
    await rejected;
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('checks bytes rather than UTF-16 length and cancels an oversized chunked stream', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('中文')); }, cancel });
    await expect(readResponseBytes(new Response(body), 5)).rejects.toThrow(/size/);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it('closes a declared oversized body before reading any chunks', async () => {
    const cancel = vi.fn();
    const pull = vi.fn();
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    await expect(readResponseBytes(new Response(body, { headers: { 'content-length': '10' } }), 5)).rejects.toThrow(/size/);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('keeps exact bytes at the boundary and releases the lock', async () => {
    const response = new Response('中文');
    await expect(readResponseBytes(response, 6)).resolves.toEqual(Buffer.from('中文'));
    expect(response.body?.locked).toBe(false);
  });

  it('does not return success if the caller aborts while a final chunk arrives', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream({ pull(stream) { controller.abort(new Error('cancelled')); stream.enqueue(new Uint8Array(1)); }, cancel }, { highWaterMark: 0 });
    await expect(readResponseBytes(new Response(body), 6, controller.signal)).rejects.toThrow('cancelled');
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });
});
