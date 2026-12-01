import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InformationFetchService } from './information-fetch.service';
import { MAX_FEED_BYTES } from './feed-parser';

const origin = 'https://news.example.com/feed';
const rss = '<rss version="2.0"><channel><title>News</title><item><title>Release</title><link>https://news.example.com/release</link></item></channel></rss>';

describe('information fetch protocol and safety', () => {
  const request = vi.fn();
  const service = new InformationFetchService({ request } as any);
  beforeEach(() => { request.mockReset(); request.mockResolvedValue(new Response(rss, { headers: { 'content-type': 'application/rss+xml' } })); });

  it('uses the SSRF-safe public-only transport with bounded time and preserved query parameters', async () => {
    const result = await service.fetch(`${origin}?topic=AI&topic=commerce&q=a%20%26%20b`);
    expect(result.entries[0].title).toBe('Release');
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(origin);
    expect(init).toMatchObject({ publicOnly: true, timeoutMs: 15_000 });
    expect([...init.query]).toEqual([['topic', 'AI'], ['topic', 'commerce'], ['q', 'a & b']]);
    expect(init.headers.authorization).toBeUndefined();
  });

  it('rejects credentialed and local URLs before any transport call', async () => {
    await expect(service.fetch('http://127.0.0.1/feed')).rejects.toThrow();
    await expect(service.fetch(`${origin}?api_key=private`)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('sends conditional headers and accepts a bodyless 304 with updated cache metadata', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: 'W/"v2"' } }));
    const result = await service.fetch(origin, { etag: '"v1"', lastModified: 'Wed, 11 Nov 2026 00:00:00 GMT' });
    expect(request.mock.calls[0][1].headers).toMatchObject({ 'if-none-match': '"v1"', 'if-modified-since': 'Wed, 11 Nov 2026 00:00:00 GMT' });
    expect(result).toMatchObject({ notModified: true, entries: [], etag: 'W/"v2"', lastModified: 'Wed, 11 Nov 2026 00:00:00 GMT' });
  });

  it('does not accept unsolicited 304 responses as fresh content', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await expect(service.fetch(origin, { etag: null, lastModified: null })).rejects.toThrow(/HTTP 304/);
  });

  it('does not send control characters or oversized cache validators', async () => {
    await service.fetch(origin, { etag: '"ok"\r\nX-Private: yes', lastModified: 'x'.repeat(201) });
    expect(request.mock.calls[0][1].headers['if-none-match']).toBeUndefined();
    expect(request.mock.calls[0][1].headers['if-modified-since']).toBeUndefined();
  });

  it('keeps response cache validators intact rather than truncating them into invalid values', async () => {
    request.mockResolvedValueOnce(new Response(rss, { headers: { etag: `"${'x'.repeat(600)}"`, 'last-modified': 'Wed, 11 Nov 2026 00:00:00 GMT' } }));
    const result = await service.fetch(origin);
    expect(result.etag).toBeNull();
    expect(result.lastModified).toBe('Wed, 11 Nov 2026 00:00:00 GMT');
  });

  it('cancels HTTP errors without reading or exposing the upstream response', async () => {
    const cancel = vi.fn();
    request.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('private-provider-error')); }, cancel }), { status: 403 }));
    await expect(service.fetch(origin)).rejects.toThrow('来源暂不可用（HTTP 403）');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects oversized declared responses before reading them', async () => {
    const cancel = vi.fn();
    request.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers: { 'content-length': `${MAX_FEED_BYTES + 1}` } }));
    await expect(service.fetch(origin)).rejects.toThrow(/2 MB/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('enforces the response limit on streams even without Content-Length and cancels the reader', async () => {
    const cancel = vi.fn();
    request.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_FEED_BYTES)); controller.enqueue(new Uint8Array(1)); }, cancel })));
    await expect(service.fetch(origin)).rejects.toThrow(/2 MB/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects a successful empty response instead of replacing the cache with empty entries', async () => {
    request.mockResolvedValueOnce(new Response(null));
    await expect(service.fetch(origin)).rejects.toThrow(/空内容/);
  });

  it('discovers one declared public feed and does not forward the original validators to another URL', async () => {
    request.mockResolvedValueOnce(new Response('<html><head><link rel="alternate" type="application/atom+xml" href="/actual.xml"></head></html>', { headers: { 'content-type': 'text/html' } }));
    request.mockResolvedValueOnce(new Response(rss, { headers: { etag: '"feed-etag"' } }));
    const result = await service.fetch(origin, { etag: '"html-etag"', lastModified: null });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe('https://news.example.com/actual.xml');
    expect(request.mock.calls[1][1]).toMatchObject({ publicOnly: true });
    expect(request.mock.calls[1][1].headers['if-none-match']).toBeUndefined();
    expect(result.url).toBe('https://news.example.com/actual.xml');
    expect(result.etag).toBe('"feed-etag"');
  });

  it('does not recursively follow HTML declarations or silently accept an arbitrary website', async () => {
    const html = '<html><link rel="alternate" type="application/rss+xml" href="/next"/></html>';
    request.mockResolvedValueOnce(new Response(html, { headers: { 'content-type': 'text/html' } }));
    request.mockResolvedValueOnce(new Response(html, { headers: { 'content-type': 'text/html' } }));
    await expect(service.fetch(origin)).rejects.toThrow(/未识别/);
    expect(request).toHaveBeenCalledTimes(2);
    request.mockReset();
    request.mockResolvedValueOnce(new Response('<html>No feed declared</html>', { headers: { 'content-type': 'text/html' } }));
    await expect(service.fetch(origin)).rejects.toThrow(/网页没有声明订阅源/);
    expect(request).toHaveBeenCalledOnce();
  });
});
