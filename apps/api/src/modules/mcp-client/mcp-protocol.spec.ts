import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { assertPublicHttpUrl, callRemoteTool, connectAndListTools, McpClientError } from './mcp-protocol';

describe('assertPublicHttpUrl (SSRF guard)', () => {
  it('放行公网 http(s) URL', () => {
    expect(() => assertPublicHttpUrl('https://mcp.deepwiki.com/mcp')).not.toThrow();
    expect(() => assertPublicHttpUrl('http://example.com:8080/mcp')).not.toThrow();
  });
  it('拒绝非 http(s) 协议', () => {
    for (const u of ['file:///etc/passwd', 'ftp://x/y', 'ws://x/y']) {
      expect(() => assertPublicHttpUrl(u)).toThrow(McpClientError);
    }
  });
  it('拒绝 localhost / 内网 / 回环 / 链路本地', () => {
    for (const u of [
      'http://localhost/mcp',
      'http://127.0.0.1/mcp',
      'http://10.1.2.3/mcp',
      'http://192.168.0.10/mcp',
      'http://172.16.5.5/mcp',
      'http://169.254.169.254/latest/meta-data', // AWS metadata
      'http://[::1]/mcp',
      'http://foo.internal/mcp',
      'http://bar.local/mcp',
    ]) {
      expect(() => assertPublicHttpUrl(u), u).toThrow(McpClientError);
    }
  });
  it('拒绝非法 URL', () => {
    expect(() => assertPublicHttpUrl('not a url')).toThrow(McpClientError);
  });
});

describe('MCP Streamable HTTP using a real local fixture', () => {
  let server: Server; let origin: string;
  let deletes = 0; let invocations = 0; let listRequests = 0;
  const seen: Array<{ method: string; headers: Record<string, unknown> }> = [];
  const tool = { name: 'search_docs', description: '搜索文档', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, annotations: { readOnlyHint: true, destructiveHint: false } };
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      if (req.method === 'DELETE') { deletes++; if (req.url === '/cleanup-slow') return; res.writeHead(204); res.end(); return; }
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
      const message = JSON.parse(Buffer.concat(chunks).toString());
      const mode = req.url;
      seen.push({ method: message.method, headers: req.headers });
      const json = (result: unknown, id = message.id) => { res.writeHead(200, { 'content-type': 'application/json', ...(message.method === 'initialize' ? { 'mcp-session-id': 'fixture-session' } : {}) }); res.end(JSON.stringify({ jsonrpc: '2.0', id, result })); };
      if (message.method === 'initialize') {
        if (mode === '/redirect') { res.writeHead(302, { location: '/json' }); res.end(); return; }
        json({ protocolVersion: mode === '/unsupported' ? '9999-01-01' : '2025-06-18', serverInfo: { name: 'local-fixture', version: '1' }, capabilities: mode === '/no-tools' ? {} : { tools: {} } }); return;
      }
      if (message.method === 'notifications/initialized') { res.writeHead(mode === '/bad-notification' ? 401 : 202); res.end(); return; }
      if (message.method === 'tools/call') { invocations++; json({ content: [{ type: 'text', text: 'fixture result' }], structuredContent: { matched: 1 }, isError: mode === '/tool-error' }); return; }
      listRequests++;
      if (mode === '/cancel') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': waiting\n\n'); return; }
      if (mode === '/oversized') { res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(3 * 1024 * 1024) }); res.end(); return; }
      if (mode === '/html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('not MCP, secret-token'); return; }
      if (mode === '/http-error') { res.writeHead(503); res.end('Authorization: Bearer secret-token'); return; }
      if (mode === '/rpc-error') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'secret-token' } })); return; }
      if (mode === '/wrong-id') { json({ tools: [tool] }, message.id + 1); return; }
      if (mode === '/duplicate') { json({ tools: [tool, tool] }); return; }
      if (mode === '/cursor-loop') { json({ tools: [], nextCursor: 'same' }); return; }
      if (mode === '/page-limit') { json({ tools: [], nextCursor: String(listRequests) }); return; }
      if (mode === '/tool-limit') { json({ tools: Array.from({ length: 201 }, (_, index) => ({ ...tool, name: `tool_${index}` })) }); return; }
      if (mode === '/pages') { json(message.params.cursor ? { tools: [{ ...tool, name: 'second' }] } : { tools: [tool], nextCursor: 'next' }); return; }
      if (mode === '/sse-cr') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [tool] } })}\r\r`); return;
      }
      if (mode === '/sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const body = Buffer.from(`: keepalive\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":${message.id},"result":${JSON.stringify({ tools: [tool] })}}\r\n\r\n`);
        const split = body.indexOf(Buffer.from('搜索')) + 1;
        res.write(body.subarray(0, split));
        const timer = setTimeout(() => res.write(body.subarray(split)), 10);
        res.on('close', () => clearTimeout(timer)); return;
      }
      json({ tools: [tool] });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => { vi.stubEnv('MODEL_GATEWAY_ALLOWED_ORIGINS', origin); deletes = 0; invocations = 0; listRequests = 0; seen.length = 0; });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

  it('initializes, negotiates version, preserves annotations and closes its session', async () => {
    const result = await connectAndListTools(`${origin}/json`, 'Bearer test-credential');
    expect(result.tools).toEqual([tool]); expect(result.serverInfo).toEqual({ name: 'local-fixture', version: '1', protocolVersion: '2025-06-18' });
    expect(seen.map((entry) => entry.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(seen[1].headers['mcp-session-id']).toBe('fixture-session'); expect(seen[2].headers['mcp-protocol-version']).toBe('2025-06-18');
    expect(seen.every((entry) => entry.headers.authorization === 'Bearer test-credential')).toBe(true); expect(deletes).toBe(1);
  });
  it('reads chunked multiline SSE, skips notifications and exits while the stream remains open', async () => {
    const result = await connectAndListTools(`${origin}/sse`, null, { timeoutMs: 1000 });
    expect(result.tools[0].description).toBe('搜索文档'); expect(deletes).toBe(1);
  });
  it('supports CR-only SSE line endings', async () => { expect((await connectAndListTools(`${origin}/sse-cr`)).tools[0].name).toBe('search_docs'); });
  it('collects all pages', async () => { expect((await connectAndListTools(`${origin}/pages`)).tools.map((entry) => entry.name)).toEqual(['search_docs', 'second']); });
  it('calls exactly once, preserves structuredContent and reports tool-level errors', async () => {
    const result = await callRemoteTool(`${origin}/tool-error`, null, 'search_docs', { query: 'fixture' });
    expect(result).toMatchObject({ isError: true, text: 'fixture result', structured: { matched: 1 } }); expect(invocations).toBe(1); expect(deletes).toBe(1);
  });
  it.each([
    ['/wrong-id', /ID/], ['/duplicate', /重复工具/], ['/cursor-loop', /游标/], ['/page-limit', /10 页/], ['/tool-limit', /200/],
    ['/oversized', /2 MiB/], ['/html', /JSON 或 SSE/], ['/unsupported', /协议版本/], ['/no-tools', /tools 能力/], ['/bad-notification', /401/],
  ])('fails closed for %s and cleans up the session', async (path, pattern) => {
    await expect(connectAndListTools(origin + path)).rejects.toThrow(pattern); expect(deletes).toBe(1);
  });
  it.each(['/http-error', '/rpc-error'])('does not reflect arbitrary upstream error bodies (%s)', async (path) => {
    try { await connectAndListTools(origin + path); throw new Error('unexpected success'); }
    catch (error) { expect(error).toBeInstanceOf(McpClientError); expect((error as Error).message).not.toContain('secret-token'); }
  });
  it('never follows a redirect', async () => { await expect(connectAndListTools(`${origin}/redirect`)).rejects.toThrow(/连接失败/); expect(seen).toHaveLength(1); });
  it('cancels an in-flight stream and cleans up its session', async () => {
    const controller = new AbortController(); const promise = connectAndListTools(`${origin}/cancel`, null, { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), 50);
    await expect(promise).rejects.toThrow(/取消/); clearTimeout(timer); expect(deletes).toBe(1);
  });
  it('bounds the whole session deadline', async () => { await expect(connectAndListTools(`${origin}/cancel`, null, { timeoutMs: 50 })).rejects.toThrow(/超时/); expect(deletes).toBe(1); });
  it('bounds best-effort session cleanup without hiding a successful result', async () => {
    const started = Date.now(); const result = await connectAndListTools(`${origin}/cleanup-slow`);
    expect(result.tools[0].name).toBe('search_docs'); expect(deletes).toBe(1); expect(Date.now() - started).toBeLessThan(2500);
  });
  it('rejects header injection and oversized parameters before making any request', async () => {
    await expect(connectAndListTools(`${origin}/json`, 'Bearer token\r\nx-evil: true')).rejects.toThrow(/ASCII/);
    await expect(callRemoteTool(`${origin}/json`, null, 'search_docs', { query: 'x'.repeat(300_000) })).rejects.toThrow(/256 KiB/); expect(seen).toHaveLength(0);
  });
});
