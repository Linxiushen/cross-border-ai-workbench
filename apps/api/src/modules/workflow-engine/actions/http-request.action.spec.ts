import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpRequestAction } from './http-request.action';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup }));
const ctx = { tenantId: 'tenant', userId: 'user', runId: 'run', nodeId: 'node', upstream: {}, runInputs: {} };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); lookup.mockReset(); });

function setup(response = new Response('{}', { headers: { 'content-type': 'application/json' } })) {
  const request = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  return { request, action: new HttpRequestAction({ request } as any) };
}

describe('workflow public HTTP requests', () => {
  it('does not mutate saved headers and preserves a false JSON body', async () => {
    const { action, request } = setup();
    const headers = Object.freeze({ Authorization: 'Bearer secret' });
    await action.execute({ method: 'POST', url: 'https://api.example/action?key=private', headers, body: false }, ctx);
    expect(request).toHaveBeenCalledWith('https://api.example/action', expect.objectContaining({
      body: 'false', publicOnly: true, query: '?key=private',
      headers: expect.objectContaining({ 'content-type': 'application/json' }),
    }));
    expect(headers).toEqual({ Authorization: 'Bearer secret' });
  });

  it('forwards inherited cancellation and never starts an already canceled operation', async () => {
    const { action, request } = setup();
    const ctrl = new AbortController();
    ctrl.abort(new Error('node canceled'));
    await expect(action.execute({ method: 'GET', url: 'https://api.example' }, { ...ctx, signal: ctrl.signal })).rejects.toThrow('node canceled');
    expect(request).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['http://[::1]/internal', 'http://[::ffff:7f00:1]/internal', 'https://user:pass@api.example/action'])('blocks invalid/internal targets %s', async (url) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    const action = new HttpRequestAction(new GatewayHttpService());
    await expect(action.execute({ method: 'GET', url }, ctx)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('pins DNS checks even when a hostname looks public', async () => {
    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    const action = new HttpRequestAction(new GatewayHttpService());
    await expect(action.execute({ method: 'GET', url: 'https://api.example' }, ctx)).rejects.toThrow(/private|reserved/i);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects cross-host redirects and never forwards API credentials', async () => {
    const { action, request } = setup(new Response(null, { status: 307, headers: { location: 'https://other.example/action' } }));
    await expect(action.execute({ method: 'POST', url: 'https://api.example', headers: { Authorization: 'Bearer private' }, body: {} }, ctx)).rejects.toThrow(/redirect/i);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not include signed queries or upstream error content in failure summaries', async () => {
    const { action } = setup(new Response('UPSTREAM_SECRET', { status: 503 }));
    const result = action.execute({ method: 'GET', url: 'https://api.example/?key=QUERY_SECRET' }, ctx);
    await expect(result).rejects.toThrow(/503/);
    await expect(result).rejects.not.toThrow(/UPSTREAM_SECRET|QUERY_SECRET/);
  });

  it('counts response bytes, including multi-byte text', async () => {
    const { action } = setup(new Response('中'.repeat(2 * 1024 * 1024)));
    let failure: Error | undefined;
    await action.execute({ method: 'GET', url: 'https://api.example/' }, ctx).catch((error) => { failure = error; });
    expect(failure?.message).toMatch(/size|large/i);
  });
});
