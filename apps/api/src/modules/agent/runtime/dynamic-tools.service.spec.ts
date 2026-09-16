import { describe, it, expect } from 'vitest';
import { DynamicToolsService } from './dynamic-tools.service';

function fakeCustomMcp(rows: any[], invokeImpl?: (id: string, input: any) => any) {
  return {
    list: async (_tenantId: string, _q: any) => rows,
    invoke: async (_tenantId: string, id: string, input: any) =>
      invokeImpl ? invokeImpl(id, input) : { toolId: id, statusCode: 200, durationMs: 5, output: { echoed: input }, error: undefined },
  } as any;
}

describe('DynamicToolsService.toolsFor (custom HTTP tools)', () => {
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

  it('上游错误时 ok=false 且带 error，不抛', async () => {
    const svc = new DynamicToolsService(
      fakeCustomMcp(
        [{ id: 'a', name: 't', description: 'd', inputSchema: { type: 'object', properties: {} } }],
        () => ({ toolId: 'a', statusCode: 500, durationMs: 9, output: null, error: 'upstream returned HTTP 500' }),
      ),
    );
    const [tool] = await svc.toolsFor('t1');
    const r = await tool.execute({}, { tenantId: 't1', userId: 'u1' } as any);
    expect(r.output.ok).toBe(false);
    expect(r.output.error).toBe('upstream returned HTTP 500');
  });

  it('无 customMcp 注入时返回空数组（安全降级）', async () => {
    const svc = new DynamicToolsService(undefined);
    expect(await svc.toolsFor('t1')).toEqual([]);
  });
});
