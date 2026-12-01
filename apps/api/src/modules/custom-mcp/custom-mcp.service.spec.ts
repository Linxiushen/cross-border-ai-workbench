import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CustomMcpService } from './custom-mcp.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';

describe('HTTP tools use secure transport without pretending to be MCP', () => {
  let server: Server; let origin: string; let db: any; let row: any; let service: CustomMcpService; let requests: any[];
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
      requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
      if (req.url === '/slow') { res.writeHead(200); res.write(' '); return; }
      if (req.url === '/redirect') { res.writeHead(302, { location: '/target' }); res.end(); return; }
      if (req.url === '/oversized') { res.writeHead(200, { 'content-length': String(65 * 1024) }); res.end('x'.repeat(65 * 1024)); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', 'test-only-http-tool-master-key'); vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin); requests = [];
    row = { id: 'tool-id', tenantId: 'tenant', name: 'my_tool', description: 'test tool', endpoint: `${origin}/target`, method: 'POST', enabled: true, authHeader: null, inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, outputSchema: null };
    db = { membership: { findUnique: vi.fn().mockResolvedValue({ role: 'owner' }) }, customMcpTool: {
      findUnique: vi.fn(async ({ where }) => where.id ? row : null),
      create: vi.fn(async ({ data }) => { row = { ...row, ...data }; return row; }), update: vi.fn(async ({ data }) => { row = { ...row, ...data }; return row; }), delete: vi.fn(),
    }, customMcpToolCall: { create: vi.fn().mockResolvedValue({}) } };
    service = new CustomMcpService(db, new GatewayHttpService(), new GatewaySecretsService());
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

  it('posts JSON with encrypted-at-rest authorization and records the genuine result', async () => {
    const result = await service.create('tenant', 'owner', { name: row.name, description: row.description, endpoint: row.endpoint, inputSchema: row.inputSchema, authHeader: 'Bearer private-test-key' });
    expect(row.authHeader).toMatch(/^http:v1:/); expect(row.authHeader).not.toContain('private-test-key'); expect(JSON.stringify(result)).not.toContain('private-test-key');
    const called = await service.invoke('tenant', row.id, { query: 'hi' });
    expect(called).toMatchObject({ statusCode: 200, output: { ok: true } }); expect(called.error).toBeUndefined();
    expect(requests[0]).toMatchObject({ method: 'POST', body: '{"query":"hi"}', authorization: 'Bearer private-test-key' }); expect(db.customMcpToolCall.create).toHaveBeenCalledOnce();
  });
  it('encodes scalar GET query arguments using the same vetted origin', async () => {
    row.method = 'GET'; const result = await service.invoke('tenant', row.id, { query: 'a & b' });
    expect(result.error).toBeUndefined(); expect(requests[0]).toMatchObject({ url: '/target?query=a+%26+b', body: '' });
  });
  it.each(['/redirect', '/oversized'])('returns a clear failure, records it and does not follow/truncate %s', async (path) => {
    row.endpoint = origin + path; const result = await service.invoke('tenant', row.id, {});
    expect(result.error).toMatch(/request failed/); expect(result.output).toBeNull(); expect(requests).toHaveLength(1); expect(db.customMcpToolCall.create).toHaveBeenCalledOnce();
  });
  it('propagates cancellation through streaming response reads', async () => {
    row.endpoint = `${origin}/slow`; const controller = new AbortController(); const promise = service.invoke('tenant', row.id, {}, controller.signal);
    const timer = setTimeout(() => controller.abort(), 50); const result = await promise; clearTimeout(timer);
    expect(result.error).toMatch(/cancelled/); expect(db.customMcpToolCall.create).toHaveBeenCalledOnce();
  });
  it('blocks cross-tenant reads/calls and disabled tools before networking', async () => {
    await expect(service.invoke('other', row.id, {})).rejects.toThrow(/not found/);
    row.enabled = false; await expect(service.invoke('tenant', row.id, {})).rejects.toThrow(/disabled/); expect(requests).toEqual([]);
  });
  it('rejects a tool whose configuration changed after approval', async () => {
    row.updatedAt = new Date();
    await expect(service.invoke('tenant', row.id, {}, undefined, new Date(row.updatedAt.getTime() - 1).toISOString())).rejects.toThrow(/configuration changed/);
    expect(requests).toEqual([]);
  });
  it('validates input schema before making a request', async () => {
    await expect(service.invoke('tenant', row.id, { unknown: true })).rejects.toThrow(/inputSchema/); expect(requests).toEqual([]);
  });
  it('blocks old plaintext credentials without sending them to the network', async () => {
    row.authHeader = 'Bearer legacy-test-key'; const result = await service.invoke('tenant', row.id, {});
    expect(result.error).toBeTruthy(); expect(requests).toEqual([]); expect(JSON.stringify(result)).not.toContain('legacy-test-key');
  });
  it('requires administrator membership for HTTP tool configuration', async () => {
    db.membership.findUnique.mockResolvedValue({ role: 'operator' });
    await expect(service.create('tenant', 'operator', { name: row.name, description: row.description, endpoint: row.endpoint, inputSchema: row.inputSchema })).rejects.toThrow(/administrators/);
    await expect(service.update('tenant', row.id, 'operator', { enabled: false })).rejects.toThrow(/administrators/);
    await expect(service.remove('tenant', row.id, 'operator')).rejects.toThrow(/administrators/); expect(db.customMcpTool.update).not.toHaveBeenCalled();
  });
});
