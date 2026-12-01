import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { GatewayHttpService, isPublicGatewayAddress } from './gateway-http.service';
import { gatewayUrl } from './gateway-url';

const { dnsLookup } = vi.hoisted(() => ({ dnsLookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dnsLookup }));

describe('gateway endpoint safety and streaming', () => {
  let server: Server;
  let origin: string;
  let port: number;
  let visitedRedirectTarget = 0;
  let closedStalledResponses = 0;
  const service = new GatewayHttpService();

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/redirect') { res.writeHead(302, { location: '/redirect-target' }); res.end(); return; }
      if (req.url === '/redirect-target') visitedRedirectTarget++;
      if (req.url === '/not-modified') { res.writeHead(304, { etag: 'W/"cached"' }); res.end(); return; }
      if (req.url === '/oversized') { res.writeHead(200, { 'content-length': String(17 * 1024 * 1024) }); res.end(); return; }
      if (req.url === '/invalid-status') { res.writeHead(700); res.end('upstream error text must not escape'); return; }
      if (req.url === '/stalled-stream') {
        res.once('close', () => { closedStalledResponses++; });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: first\n\n');
        return;
      }
      if (req.url === '/slow') { req.on('close', () => res.destroy()); return; }
      if (req.url === '/stream') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: one\n\n'); setTimeout(() => res.end('data: two\n\n'), 10); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ host: req.headers.host, url: req.url, data: [{ id: 'test-model' }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    origin = `http://127.0.0.1:${port}`;
  });
  afterEach(() => { vi.unstubAllEnvs(); dnsLookup.mockReset(); });
  afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

  it.each(['127.0.0.1', '10.2.3.4', '172.20.0.1', '192.168.1.2', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:7f00:1', 'fc00::1', 'fe80::1', '2001:db8::1'])('rejects private/reserved address %s', (address) => {
    expect(isPublicGatewayAddress(address)).toBe(false);
  });
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('allows public address %s', (address) => {
    expect(isPublicGatewayAddress(address)).toBe(true);
  });

  it('requires exact administrator origin approval for direct private addresses', async () => {
    await expect(service.request(origin)).rejects.toThrow(/Private gateway origin/);
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', `${origin}/v1`);
    await expect(service.request(origin)).rejects.toThrow(/Private gateway origin/);
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    expect((await service.request(origin)).status).toBe(200);
  });

  it('rejects a public-looking hostname resolving to private addresses', async () => {
    dnsLookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(service.request('https://gateway.example.test/v1/models')).rejects.toThrow(/DNS resolved/);
  });

  it('rejects mixed public/private DNS answers', async () => {
    dnsLookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]);
    await expect(service.request('https://gateway.example.test/v1/models')).rejects.toThrow(/DNS resolved/);
  });

  it('never applies private gateway origin allowlists to public-only content requests', async () => {
    const hostOrigin = `http://gateway.example.test:${port}`;
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', `${origin},${hostOrigin}`);
    expect(() => service.validateUrl(origin, true)).toThrow(/Private gateway origin/);
    await expect(service.request(origin, { publicOnly: true })).rejects.toThrow(/Private gateway origin/);
    dnsLookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(service.request(hostOrigin, { publicOnly: true })).rejects.toThrow(/DNS resolved/);
  });

  it('pins the vetted DNS answer and preserves the original Host', async () => {
    const hostOrigin = `http://gateway.example.test:${port}`;
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', hostOrigin);
    dnsLookup.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    const response = await service.request(hostOrigin);
    expect((await response.json()).host).toBe(`gateway.example.test:${port}`);
    expect(dnsLookup).toHaveBeenCalledTimes(1);
  });

  it('never follows redirects', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    await expect(service.request(`${origin}/redirect`)).rejects.toThrow(/redirects are not allowed/);
    expect(visitedRedirectTarget).toBe(0);
  });

  it('returns a bodyless 304 as cache validation rather than rejecting it as a redirect', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const response = await service.request(`${origin}/not-modified`, { headers: { 'if-none-match': 'W/"cached"' } });
    expect(response.status).toBe(304);
    expect(response.body).toBeNull();
    expect(response.headers.get('etag')).toBe('W/"cached"');
  });

  it('preserves repeated query parameters for public feeds without weakening query validation', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const response = await service.request(`${origin}/feed`, { query: new URLSearchParams([['topic', 'AI'], ['topic', 'commerce']]) });
    expect((await response.json()).url).toBe('/feed?topic=AI&topic=commerce');
    await expect(service.request(origin, { query: new URLSearchParams([['q', 'injected\r\nheader']]) })).rejects.toThrow(/query parameters are invalid/);
  });

  it('encodes bounded runtime queries after validating the configured base URL', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const response = await service.request(`${origin}/search`, { query: { q: 'a & b', token: 'runtime-only' } });
    expect((await response.json()).url).toBe('/search?q=a+%26+b&token=runtime-only');
    await expect(service.request(`${origin}/search?token=embedded`)).rejects.toThrow(/without embedded credentials, query/);
  });
  it('rejects query injection/control characters and excessive runtime query size', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    await expect(service.request(origin, { query: { q: 'hello\r\nx-injected: true' } })).rejects.toThrow(/query parameters are invalid/);
    await expect(service.request(origin, { query: { q: 'x'.repeat(17_000) } })).rejects.toThrow(/size limit/);
    await expect(service.request(origin, { query: Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`k${index}`, 'x'])) })).rejects.toThrow(/query parameters are invalid/);
  });

  it('returns a readable streaming body', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const response = await service.request(`${origin}/stream`);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('one');
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toContain('two');
    expect((await reader.read()).done).toBe(true);
  });

  it('aborts an upstream request when the caller cancels', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const controller = new AbortController();
    const pending = service.request(`${origin}/slow`, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it('times out an unresponsive endpoint', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    await expect(service.request(`${origin}/slow`, { timeoutMs: 20 })).rejects.toThrow(/abort/i);
  });

  it('rejects invalid native HTTP status codes without throwing outside the request promise', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    await expect(service.request(`${origin}/invalid-status`)).rejects.toThrow('Gateway returned an invalid HTTP status');
  });

  it('keeps the total timeout active after headers and destroys a stalled body connection', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const closedBefore = closedStalledResponses;
    const response = await service.request(`${origin}/stalled-stream`, { timeoutMs: 150 });
    const reader = response.body!.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('first');
      await expect(reader.read()).rejects.toThrow();
    } finally { reader.releaseLock(); }
    await vi.waitFor(() => expect(closedStalledResponses).toBe(closedBefore + 1));
  });

  it('cancels a body read and releases the caller listener and upstream connection', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const closedBefore = closedStalledResponses;
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const response = await service.request(`${origin}/stalled-stream`, { signal: controller.signal });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    reader.releaseLock();
    expect(response.body!.locked).toBe(false);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    await vi.waitFor(() => expect(closedStalledResponses).toBe(closedBefore + 1));
  });

  it('aborts a pending body read after the response headers have arrived', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    const closedBefore = closedStalledResponses;
    const controller = new AbortController();
    const response = await service.request(`${origin}/stalled-stream`, { signal: controller.signal });
    const reader = response.body!.getReader();
    await reader.read();
    const pending = reader.read();
    controller.abort();
    try { await expect(pending).rejects.toThrow(); } finally { reader.releaseLock(); }
    await vi.waitFor(() => expect(closedStalledResponses).toBe(closedBefore + 1));
  });

  it('times out a DNS lookup that never completes', async () => {
    dnsLookup.mockReturnValue(new Promise(() => {}));
    await expect(service.request('https://dns-stall.example.test/v1/models', { timeoutMs: 20 })).rejects.toThrow(/timed out/);
  });

  it('rejects oversized responses before reading their bodies', async () => {
    vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin);
    await expect(service.request(`${origin}/oversized`)).rejects.toThrow(/size limit/);
  });

  it.each(['file:///etc/passwd', 'https://user:secret@example.com', 'https://example.com?key=secret', 'https://example.com#token'])('rejects unsafe URL %s', (url) => {
    expect(() => service.validateUrl(url)).toThrow();
  });

  it('joins versioned and reverse-proxy paths without duplicating v1', () => {
    expect(gatewayUrl('https://example.com/v1/', 'models')).toBe('https://example.com/v1/models');
    expect(gatewayUrl('https://example.com/api', 'chat/completions')).toBe('https://example.com/api/v1/chat/completions');
    expect(gatewayUrl('https://example.com', 'messages')).toBe('https://example.com/v1/messages');
  });
});
