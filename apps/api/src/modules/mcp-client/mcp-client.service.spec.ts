import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpClientService } from './mcp-client.service';
import { GatewaySecretsService } from '../model-gateway/gateway-secrets.service';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { McpClientError } from './mcp-protocol';
const { connect, call } = vi.hoisted(() => ({ connect: vi.fn(), call: vi.fn() }));
vi.mock('./mcp-protocol', async (original) => ({ ...await original<any>(), connectAndListTools: connect, callRemoteTool: call }));

describe('tenant MCP connections', () => {
  const tool = { name: 'search', inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1 } }, required: ['query'], additionalProperties: false }, annotations: { readOnlyHint: true } };
  let db: any; let row: any; let service: McpClientService;
  beforeEach(() => {
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', 'test-only-mcp-key-at-least-sixteen');
    row = { id: 'connection', tenantId: 'tenant', name: 'Docs', url: 'https://example.com/mcp', transport: 'streamable_http', enabled: true,
      authHeader: null, status: 'connected', lastError: null, tools: [tool], toolCount: 1, serverInfo: { name: 'docs' }, lastConnectedAt: new Date(), createdAt: new Date(), updatedAt: new Date(), createdBy: 'owner' };
    db = { membership: { findUnique: vi.fn().mockResolvedValue({ role: 'owner' }) }, mcpServerConnection: {
      findUnique: vi.fn(async ({ where }) => where.id ? row : null), findMany: vi.fn(async () => [row]),
      create: vi.fn(async ({ data }) => { row = { ...row, ...data }; return row; }),
      update: vi.fn(async ({ data }) => { row = { ...row, ...data }; return row; }),
      updateMany: vi.fn(async ({ data }) => { row = { ...row, ...data }; return { count: 1 }; }), delete: vi.fn().mockResolvedValue({}),
    } };
    service = new McpClientService(db, new GatewayHttpService(), new GatewaySecretsService());
    connect.mockReset().mockResolvedValue({ serverInfo: { name: 'Docs', version: '1', protocolVersion: '2025-06-18' }, tools: [tool] });
    call.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'found' }], isError: false, text: 'found' });
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(['operator', 'viewer', undefined])('rejects configuration writes from role %s', async (role) => {
    db.membership.findUnique.mockResolvedValue(role ? { role } : null);
    await expect(service.create('tenant', 'user', { name: 'Docs', url: row.url })).rejects.toThrow(/管理员/);
    await expect(service.update('tenant', row.id, 'user', { enabled: false })).rejects.toThrow(/管理员/);
    await expect(service.remove('tenant', row.id, 'user')).rejects.toThrow(/管理员/);
    expect(db.mcpServerConnection.create).not.toHaveBeenCalled(); expect(db.mcpServerConnection.update).not.toHaveBeenCalled();
  });
  it('encrypts credentials at rest, passes decrypted auth to transport and never returns the secret', async () => {
    const result = await service.create('tenant', 'owner', { name: 'Docs', url: row.url, authHeader: 'Bearer private-test-value' });
    const stored = db.mcpServerConnection.create.mock.calls[0][0].data.authHeader;
    expect(stored).toMatch(/^mcp:v1:/); expect(stored).not.toContain('private-test-value');
    expect(connect).toHaveBeenCalledWith(row.url, 'Bearer private-test-value', expect.any(Object));
    expect(JSON.stringify(result)).not.toContain('private-test-value'); expect(result.status).toBe('connected'); expect(result.hasAuthHeader).toBe(true);
  });
  it('does not silently save plaintext when no master key is configured', async () => {
    vi.stubEnv('MODEL_GATEWAY_MASTER_KEY', ''); vi.stubEnv('BYOK_MASTER_KEY', '');
    await expect(service.create('tenant', 'owner', { name: 'Docs', url: row.url, authHeader: 'Bearer secret' })).rejects.toThrow(/MASTER_KEY/);
    expect(db.mcpServerConnection.create).not.toHaveBeenCalled();
  });
  it('keeps failed discovery visible as error with an empty tool list', async () => {
    connect.mockRejectedValue(new Error('secret-token http://user:pass@upstream'));
    const result = await service.create('tenant', 'owner', { name: 'Docs', url: row.url });
    expect(result.status).toBe('error'); expect(result.tools).toEqual([]); expect(result.toolCount).toBe(0);
    expect(JSON.stringify(result)).not.toMatch(/secret-token|user:pass/);
  });
  it('invalidates all metadata whenever a configuration is edited', async () => {
    const result = await service.update('tenant', row.id, 'owner', { url: 'https://other.example/mcp' });
    expect(result).toMatchObject({ status: 'unknown', tools: [], toolCount: 0, serverInfo: null, lastConnectedAt: null }); expect(connect).not.toHaveBeenCalled();
  });
  it('does not let a probe overwrite newer edits', async () => {
    db.mcpServerConnection.updateMany.mockResolvedValue({ count: 0 });
    const result = await service.refresh('tenant', row.id);
    expect(result.ok).toBe(false); expect(result.error).toMatch(/配置已更改/);
    expect(db.mcpServerConnection.updateMany.mock.calls[0][0].where).toMatchObject({ id: row.id, tenantId: 'tenant', updatedAt: row.updatedAt });
  });
  it('binds execution to the configuration revision seen before approval', async () => {
    const observed = await service.enabledConnections('tenant');
    expect(observed[0].revision).toMatch(/^[a-f0-9]{64}$/);
    // Even an edit in the same timestamp millisecond must invalidate the grant.
    row.url = 'https://new.example.com/mcp';
    await expect(service.callTool('tenant', row.id, 'search', { query: 'hi' }, undefined, observed[0].revision)).rejects.toThrow(/审批后已变更/);
    expect(call).not.toHaveBeenCalled();
  });
  it('redacts legacy URL credentials and arbitrary historical errors from public responses', async () => {
    row.url = 'https://legacy:private@example.com/mcp?apiKey=secret#fragment'; row.lastError = 'MCP HTTP 401 secret upstream-token';
    const result = await service.get('tenant', row.id);
    expect(result.url).toBe('https://example.com/mcp'); expect(result.status).toBe('needs_configuration');
    expect(result.tools).toEqual([]); expect(JSON.stringify(result)).not.toMatch(/private|secret|upstream-token/);
  });
  it.each(['error', 'unknown'])('does not expose cached tools from %s connections', async (status) => {
    row.status = status;
    expect((await service.get('tenant', row.id)).tools).toEqual([]); expect(await service.enabledConnections('tenant')).toEqual([]);
    await expect(service.callTool('tenant', row.id, 'search', { query: 'hi' })).rejects.toThrow(/尚未成功测试/); expect(call).not.toHaveBeenCalled();
  });
  it('does not expose or execute disabled tools', async () => {
    row.enabled = false;
    expect((await service.tools('tenant', row.id)).tools).toEqual([]); expect(await service.enabledConnections('tenant')).toEqual([]);
    await expect(service.refresh('tenant', row.id)).rejects.toThrow(/先启用/); expect(connect).not.toHaveBeenCalled();
  });
  it('blocks legacy plaintext credentials until explicitly re-saved', async () => {
    row.authHeader = 'Bearer legacy-secret';
    expect(await service.enabledConnections('tenant')).toEqual([]);
    const result = await service.refresh('tenant', row.id); expect(result.ok).toBe(false); expect(connect).not.toHaveBeenCalled();
    expect((await service.get('tenant', row.id)).credentialState).toBe('requires_resave');
  });
  it('isolates tenants for reads, refreshes and calls', async () => {
    await expect(service.get('other', row.id)).rejects.toThrow(/不存在/);
    await expect(service.refresh('other', row.id)).rejects.toThrow(/不存在/);
    await expect(service.callTool('other', row.id, 'search', { query: 'hi' })).rejects.toThrow(/不存在/);
    expect(connect).not.toHaveBeenCalled(); expect(call).not.toHaveBeenCalled();
  });
  it('enforces cached tool names and inputSchema before transport', async () => {
    await expect(service.callTool('tenant', row.id, 'unknown', {})).rejects.toThrow(/清单/);
    await expect(service.callTool('tenant', row.id, 'search', { query: '' })).rejects.toThrow(/inputSchema/);
    await expect(service.callTool('tenant', row.id, 'search', { query: 'hi', unexpected: true })).rejects.toThrow(/inputSchema/);
    expect(call).not.toHaveBeenCalled();
  });
  it('propagates cancellation without poisoning the connection cache', async () => {
    const controller = new AbortController(); controller.abort(); call.mockRejectedValue(new McpClientError('MCP 请求已取消'));
    await expect(service.callTool('tenant', row.id, 'search', { query: 'hi' }, controller.signal)).rejects.toThrow(/取消/);
    expect(call).toHaveBeenCalledWith(row.url, null, 'search', { query: 'hi' }, expect.objectContaining({ signal: controller.signal }));
    expect(db.mcpServerConnection.updateMany).not.toHaveBeenCalled();
  });
  it('clears cached tools after a genuine transport failure', async () => {
    call.mockRejectedValue(new McpClientError('MCP tools/call HTTP 502'));
    await expect(service.callTool('tenant', row.id, 'search', { query: 'hi' })).rejects.toThrow(/502/);
    expect((await service.get('tenant', row.id)).tools).toEqual([]); expect(row.status).toBe('error');
  });
  it('rejects legacy SSE configuration with a truthful error', async () => {
    await expect(service.create('tenant', 'owner', { name: 'Docs', url: row.url, transport: 'sse' })).rejects.toThrow(/旧版 SSE/); expect(connect).not.toHaveBeenCalled();
  });
});
