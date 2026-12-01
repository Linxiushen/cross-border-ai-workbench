import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkstationAppsService } from './workstation-apps.service';
import { exportConversation, validateImportedGraph } from './chatgraph.contract';

const message = { id: 'message-1', role: 'user' as const, content: '请比较两款产品' };
const graph = () => ({
  schemaVersion: 2, revision: 0, id: 'graph-1', title: '产品比较', description: '',
  createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z', mode: 'outline',
  source: { platform: 'Neptune Agent', url: '', complete: 'provided' }, messages: [message],
  nodes: [{ id: 'root', label: '产品比较', summary: '', type: 'topic', stance: 'unknown', status: 'open', sourceIds: ['message-1'], parentId: null, note: '', importance: 3 }], edges: [],
});

describe('WorkstationAppsService ownership and external contract', () => {
  const findFirst = vi.fn();
  const service = new WorkstationAppsService({ conversation: { findFirst } } as any);
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv('CHATGRAPH_BASE_URL', 'http://127.0.0.1:4317');
    vi.stubEnv('CHATGRAPH_API_KEY', 'private-proxy-token');
    vi.stubGlobal('fetch', fetchMock);
    findFirst.mockResolvedValue({ id: 'conversation-1', title: '产品比较', messages: [message] });
    fetchMock.mockResolvedValue(Response.json(graph()));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it('reads only the current tenant and user, and never contacts ChatGraph for missing ownership', async () => {
    findFirst.mockResolvedValue(null);
    await expect(service.import('tenant-a', 'user-a', 'conversation-1')).rejects.toThrow('会话不存在');
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'conversation-1', tenantId: 'tenant-a', userId: 'user-a' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only visible text to the configured origin and returns the validated graph', async () => {
    findFirst.mockResolvedValue({ title: '产品比较', messages: [{ ...message, content: { text: message.content, reasoning: 'hidden', toolCalls: [{ token: 'not-for-export' }], attachments: ['private-asset'] } }] });
    const result: any = await service.import('tenant-a', 'user-a', 'conversation-1');
    expect(result.engine).toBe('chatgraph');
    expect(result.persisted).toBe(false);
    expect(result.graph.messages).toEqual([message]);
    const [destination, init] = fetchMock.mock.calls[0];
    expect(String(destination)).toBe('http://127.0.0.1:4317/api/import');
    expect(init.redirect).toBe('error');
    expect(init.headers.Authorization).toBe('Bearer private-proxy-token');
    expect(init.body).not.toContain('hidden');
    expect(init.body).not.toContain('not-for-export');
    expect(init.body).not.toContain('private-asset');
    expect(JSON.parse(init.body).mode).toBe('outline');
  });

  it('fails closed for unsupported configuration instead of accepting a supplied URL or redirect', async () => {
    vi.stubEnv('CHATGRAPH_BASE_URL', 'http://169.254.169.254/');
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('知识服务地址配置无效');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cancels an unread response body when upstream authentication fails', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    }));
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('拒绝了连接');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels an unread success body with an unsupported content type', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Type': 'text/html' },
    }));
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('未返回 JSON');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('cancels a still-open stream after its content exceeds the response limit', async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); },
      cancel,
    }), { headers: { 'Content-Type': 'application/json' } }));
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('超过 8 MiB');
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('keeps model configuration and deployment secrets out of status', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ aiConfigured: false, version: '0.4.2', baseUrl: 'https://private-provider.example', apiKey: 'should-not-leak' }));
    const status = await service.status();
    expect(status.reachable).toBe(true);
    expect(JSON.stringify(status)).not.toMatch(/private-provider|private-proxy-token|should-not-leak/);
  });

  it('rejects a successful response containing text from another conversation', async () => {
    const foreign = graph(); foreign.messages = [{ ...message, content: 'foreign private message' }];
    fetchMock.mockResolvedValueOnce(Response.json(foreign));
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('来源与当前会话不一致');
  });

  it('does not silently truncate outline conversations over the upstream node limit', async () => {
    findFirst.mockResolvedValue({ title: '长对话', messages: Array.from({ length: 200 }, (_, i) => ({ ...message, id: `m-${i}` })) });
    await expect(service.import('t', 'u', 'conversation-1')).rejects.toThrow('199');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call a paid AI path while the upstream model is unconfigured', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ aiConfigured: false }));
    await expect(service.import('t', 'u', 'conversation-1', 'ai')).rejects.toThrow('尚未配置可用模型');
    expect(fetchMock.mock.calls.every(([url]) => !String(url).endsWith('/api/import'))).toBe(true);
  });

  it('strips unexpected internal fields and validates original message references', () => {
    expect((validateImportedGraph({ ...graph(), credential: 'secret' }, [message], 'outline') as any).credential).toBeUndefined();
    const invalid = graph(); invalid.nodes[0].sourceIds = ['foreign'];
    expect(() => validateImportedGraph(invalid, [message], 'outline')).toThrow('无法追溯');
  });

  it('exports original text without serializing unsupported tool and image blocks', () => {
    const exported = exportConversation('会话', [{ ...message, content: [{ type: 'text', text: message.content }, { type: 'thinking', text: 'private' }, { type: 'image', source: 'hidden-image' }] }, { ...message, id: 'tool-1', role: 'tool', content: 'internal tool output' }]);
    expect(exported.messages).toEqual([message]);
  });

  it('exports a schema-v2 graph project without an upstream service or API credentials', async () => {
    vi.stubEnv('CHATGRAPH_BASE_URL', '');
    vi.stubEnv('CHATGRAPH_API_KEY', '');
    const result = await service.project('tenant-a', 'user-a', 'conversation-1');
    expect(result.schemaVersion).toBe(2);
    expect(result.mode).toBe('outline');
    expect(result.nodes[1].sourceIds).toEqual([message.id]);
    expect(result.messages).toEqual([message]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
