import { describe, it, expect, vi } from 'vitest';
import { DynamicToolsService } from './dynamic-tools.service';

function fakeCustomMcp(rows: any[], invokeImpl?: (id: string, input: any) => any) {
  return {
    list: async (_tenantId: string, _q: any) => rows,
    invoke: async (_tenantId: string, id: string, input: any) =>
      invokeImpl ? invokeImpl(id, input) : { toolId: id, statusCode: 200, durationMs: 5, output: { echoed: input }, error: undefined },
  } as any;
}

describe('DynamicToolsService.toolsFor (custom HTTP tools)', () => {
  it('loads independent inventories concurrently and keeps stable allocation when they finish out of order', async () => {
    let finishCustom!: (value: any[]) => void;
    let finishRemote!: (value: any[]) => void;
    let finishBuiltin!: (value: any) => void;
    const custom = { list: vi.fn(() => new Promise((resolve) => { finishCustom = resolve; })) };
    const remote = {
      enabledConnections: vi.fn(() => new Promise((resolve) => { finishRemote = resolve; })),
      builtinTools: vi.fn(() => new Promise((resolve) => { finishBuiltin = resolve; })),
    };
    const pending = new DynamicToolsService(custom as any, remote as any).toolsFor('tenant-a');
    expect(custom.list).toHaveBeenCalledOnce();
    expect(remote.enabledConnections).toHaveBeenCalledOnce();
    expect(remote.builtinTools).toHaveBeenCalledOnce();
    finishBuiltin({ prefix: 'platform', label: 'Platform', tools: [{ name: 'lookup' }] });
    finishRemote([{ id: 'remote', name: 'Docs', tools: [{ name: 'lookup' }] }]);
    finishCustom([{ id: 'custom', name: 'lookup' }]);
    const tools = await pending;
    expect(tools.map((tool) => tool.definition.name)).toEqual(['cmcp_lookup', 'mcp_Docs_lookup', 'platform_lookup']);
    expect(tools.every((tool) => tool.definition.requiresApproval)).toBe(true);
  });

  it('keeps healthy inventories when an independent source fails', async () => {
    const remote = {
      enabledConnections: vi.fn().mockRejectedValue(new Error('unavailable')),
      builtinTools: vi.fn().mockResolvedValue({ prefix: 'platform', label: 'Platform', tools: [{ name: 'lookup' }] }),
    };
    const tools = await new DynamicToolsService(fakeCustomMcp([{ id: 'custom', name: 'lookup' }]), remote as any).toolsFor('tenant-a');
    expect(tools.map((tool) => tool.definition.name)).toEqual(['cmcp_lookup', 'platform_lookup']);
  });

  it('为每个已启用工具生成一个 cmcp_ 前缀的 MCPTool，名字去重 + 合法化', async () => {
    const svc = new DynamicToolsService(
      fakeCustomMcp([
        { id: 'a', name: 'My Tool!', description: 'd1', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
        { id: 'b', name: 'My Tool?', description: 'd2', inputSchema: { type: 'object', properties: {} } }, // 会和上面碰撞
      ]),
    );
    const tools = await svc.toolsFor('t1');
    expect(tools).toHaveLength(2);
    const names = tools.map((t) => t.definition.name);
    expect(names[0]).toBe('cmcp_My_Tool');
    expect(names[1]).toBe('cmcp_My_Tool_2'); // 去重
    expect(names.every((n) => /^[a-zA-Z0-9_-]{1,64}$/.test(n))).toBe(true);
    // 保留 input schema
    expect(tools[0].definition.input_schema).toMatchObject({ type: 'object', properties: { x: { type: 'string' } }, required: ['x'] });
  });

  it('坏 input schema 兜底成空对象 schema', async () => {
    const svc = new DynamicToolsService(fakeCustomMcp([{ id: 'a', name: 't', description: 'd', inputSchema: 'not-an-object' }]));
    const [tool] = await svc.toolsFor('t1');
    expect(tool.definition.input_schema).toEqual({ type: 'object', properties: {} });
  });

  it('execute 调用 CustomMcpService.invoke 并映射成 MCPToolResult(provenance=real)', async () => {
    const svc = new DynamicToolsService(
      fakeCustomMcp([{ id: 'a', name: 't', description: 'd', inputSchema: { type: 'object', properties: {} } }]),
    );
    const [tool] = await svc.toolsFor('t1');
    const r = await tool.execute({ q: 'hi' }, { tenantId: 't1', userId: 'u1' } as any);
    expect(r.output.ok).toBe(true);
    expect(r.output.statusCode).toBe(200);
    expect(r.output.data).toEqual({ echoed: { q: 'hi' } });
    expect(r.provenance?.source).toBe('real');
  });

  it('上游执行错误会失败，不能被运行时当作成功结果', async () => {
    const svc = new DynamicToolsService(
      fakeCustomMcp(
        [{ id: 'a', name: 't', description: 'd', inputSchema: { type: 'object', properties: {} } }],
        () => ({ toolId: 'a', statusCode: 500, durationMs: 9, output: null, error: 'upstream returned HTTP 500' }),
      ),
    );
    const [tool] = await svc.toolsFor('t1');
    await expect(tool.execute({}, { tenantId: 't1', userId: 'u1' } as any)).rejects.toThrow(/执行失败/);
  });

  it('无 customMcp 注入时返回空数组（安全降级）', async () => {
    const svc = new DynamicToolsService(undefined);
    expect(await svc.toolsFor('t1')).toEqual([]);
  });
});

describe('DynamicToolsService remote authority and cancellation', () => {
  const connection = { id: 'server-1', name: 'Docs', enabled: true, status: 'connected', tools: [{ name: 'lookup', description: 'Docs lookup', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false } }] };
  const client = (connections = [connection]) => ({ enabledConnections: vi.fn().mockResolvedValue(connections), builtinTools: vi.fn().mockResolvedValue(null), callTool: vi.fn().mockResolvedValue({ text: 'source', content: [], isError: false }) });

  it('retains read-only annotations but still requires approval and forwards the abort signal', async () => {
    const remote = client();
    const svc = new DynamicToolsService(undefined, remote as any);
    const [tool] = await svc.toolsFor('tenant-a');
    const ctrl = new AbortController();
    expect(tool.definition.requiresApproval).toBe(true);
    expect((tool.definition as any).remoteAnnotations).toEqual({ readOnlyHint: true, destructiveHint: false });
    await tool.execute({ query: 'docs' }, { tenantId: 'tenant-a', userId: 'user-a', signal: ctrl.signal });
    expect(remote.callTool).toHaveBeenCalledExactlyOnceWith('tenant-a', connection.id, 'lookup', { query: 'docs' }, ctrl.signal, undefined);
  });

  it('does not expose disabled, disconnected or stale-credential connections', async () => {
    const remote = client([{ ...connection, status: 'error' }, { ...connection, enabled: false }]);
    const svc = new DynamicToolsService(fakeCustomMcp([{ id: 'old', name: 'old', credentialState: 'requires_resave' }]), remote as any);
    expect(await svc.toolsFor('tenant-a')).toEqual([]);
  });

  it('rejects cross-tenant reuse before invoking the upstream service', async () => {
    const remote = client();
    const [tool] = await new DynamicToolsService(undefined, remote as any).toolsFor('tenant-a');
    await expect(tool.execute({}, { tenantId: 'tenant-b', userId: 'user-b' })).rejects.toThrow(/tenant mismatch/);
    expect(remote.callTool).not.toHaveBeenCalled();
  });

  it('never starts a cancelled remote request', async () => {
    const remote = client();
    const [tool] = await new DynamicToolsService(undefined, remote as any).toolsFor('tenant-a');
    const ctrl = new AbortController(); ctrl.abort();
    await expect(tool.execute({}, { tenantId: 'tenant-a', userId: 'user-a', signal: ctrl.signal })).rejects.toThrow();
    expect(remote.callTool).not.toHaveBeenCalled();
  });

  it('requires approval for HTTP side effects and forwards their signal', async () => {
    const custom = fakeCustomMcp([{ id: 'http-1', name: 'write', enabled: true }]);
    custom.invoke = vi.fn().mockResolvedValue({ statusCode: 200, output: { ok: true }, durationMs: 1 });
    const [tool] = await new DynamicToolsService(custom).toolsFor('tenant-a');
    const ctrl = new AbortController();
    expect(tool.definition.requiresApproval).toBe(true);
    await tool.execute({}, { tenantId: 'tenant-a', userId: 'user-a', signal: ctrl.signal });
    expect(custom.invoke).toHaveBeenCalledExactlyOnceWith('tenant-a', 'http-1', {}, ctrl.signal, undefined);
  });

  it('allocates tools across connections even when custom HTTP tools fill their source quota', async () => {
    const remote = client([{ ...connection, id: 'one', name: 'One' }, { ...connection, id: 'two', name: 'Two' }]);
    const custom = fakeCustomMcp(Array.from({ length: 30 }, (_, i) => ({ id: `custom-${i}`, name: `custom_${i}`, enabled: true })));
    const tools = await new DynamicToolsService(custom, remote as any).toolsFor('tenant-a');
    expect(tools).toHaveLength(24);
    expect(tools.map((t) => t.definition.name)).toEqual(expect.arrayContaining(['mcp_One_lookup', 'mcp_Two_lookup']));
  });

  it('preserves JSON schema root constraints and configuration revisions', async () => {
    const schema = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false, allOf: [{ properties: { query: { minLength: 2 } } }] };
    const remote = client([{ ...connection, revision: '2026-11-04T00:00:00.000Z', tools: [{ ...connection.tools[0], inputSchema: schema }] } as any]);
    const [tool] = await new DynamicToolsService(undefined, remote as any).toolsFor('tenant-a');
    expect(tool.definition.input_schema).toEqual(schema);
    await tool.execute({ query: 'docs' }, { tenantId: 'tenant-a', userId: 'user-a' });
    expect(remote.callTool).toHaveBeenCalledWith('tenant-a', connection.id, 'lookup', { query: 'docs' }, undefined, '2026-11-04T00:00:00.000Z');
  });

  it('does not return an MCP isError response as a successful tool result', async () => {
    const remote = client();
    remote.callTool.mockResolvedValue({ text: 'sensitive upstream details', content: [], isError: true });
    const [tool] = await new DynamicToolsService(undefined, remote as any).toolsFor('tenant-a');
    await expect(tool.execute({}, { tenantId: 'tenant-a', userId: 'user-a' })).rejects.toThrow(/执行错误/);
  });
});
