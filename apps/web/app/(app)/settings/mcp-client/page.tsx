'use client';

/**
 * 外部 MCP server 连接（MCP 客户端）。注册第三方 MCP server → 自动连接 + 缓存工具清单 →
 * 启用后这些工具会并进聊天 Agent 的工具集，可直接在对话里调用。
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type McpServer } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Field, Input, PageHeader, LoadingRow, EmptyState } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';

const STATUS: Record<string, { label: string; cls: string }> = {
  connected: { label: '已连接', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  error: { label: '连接失败', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  unknown: { label: '未测试', cls: 'bg-cream-200 text-ink-600 border-cream-400' },
};

export default function McpClientPage() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState('streamable_http');
  const [authHeader, setAuthHeader] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setServers(await api.mcpServersList());
    } catch (e: any) {
      toast.error(`加载失败: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const create = useCallback(async () => {
    if (!name.trim() || !url.trim()) {
      toast.error('请填写名称和 URL');
      return;
    }
    setSaving(true);
    try {
      const s = await api.mcpServersCreate({
        name: name.trim(),
        url: url.trim(),
        transport,
        authHeader: authHeader.trim() || undefined,
      });
      if (s.status === 'connected') toast.success(`已连接 ${s.name}，发现 ${s.toolCount} 个工具`);
      else toast.error(`已保存但连接失败：${s.lastError ?? '未知错误'}`);
      setOpen(false);
      setName('');
      setUrl('');
      setAuthHeader('');
      await load();
    } catch (e) {
      toast.error(`创建失败: ${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }, [name, url, transport, authHeader, load]);

  const test = useCallback(async (id: string) => {
    setTestingId(id);
    try {
      const r = await api.mcpServersTest(id);
      if (r.ok) toast.success(`连接成功，${r.toolCount} 个工具`);
      else toast.error(`连接失败：${r.error ?? '未知错误'}`);
      await load();
    } catch (e) {
      toast.error(`测试失败: ${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setTestingId(null);
    }
  }, [load]);

  const toggle = useCallback(async (s: McpServer) => {
    try {
      await api.mcpServersUpdate(s.id, { enabled: !s.enabled });
      await load();
    } catch (e) {
      toast.error(`更新失败: ${e instanceof ApiError ? e.message : String(e)}`);
    }
  }, [load]);

  const remove = useCallback(async (s: McpServer) => {
    if (!confirm(`删除 MCP 连接 "${s.name}"？`)) return;
    try {
      await api.mcpServersDelete(s.id);
      toast.success('已删除');
      await load();
    } catch (e) {
      toast.error(`删除失败: ${e instanceof ApiError ? e.message : String(e)}`);
    }
  }, [load]);

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-8 py-8">
      <PageHeader
        eyebrow="MCP Client"
        title="外部 MCP 服务器"
        subtitle="连接第三方 MCP server（streamable-HTTP）。启用后，它们的工具会自动并入聊天 AI 的工具集，可在对话里直接调用。"
        actions={<Button onClick={() => setOpen(true)}>添加 MCP server</Button>}
      />

      {loading ? (
        <Card className="p-6"><LoadingRow label="加载连接…" /></Card>
      ) : servers.length === 0 ? (
        <Card className="p-2">
          <EmptyState
            icon="🔌"
            title="还没有连接任何 MCP 服务器"
            hint="例如公开的 DeepWiki：https://mcp.deepwiki.com/mcp（无需鉴权）。添加后会自动连接并把工具接进对话。"
            action={<Button onClick={() => setOpen(true)}>添加 MCP server</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {servers.map((s) => {
            const st = STATUS[s.status] ?? STATUS.unknown;
            const tools = s.tools ?? [];
            return (
              <Card key={s.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="font-serif text-lg text-ink-900 truncate">{s.name}</h3>
                      <span className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-medium ${st.cls}`}>{st.label}</span>
                      {!s.enabled && <span className="text-[11px] text-ink-400">（已禁用）</span>}
                    </div>
                    <div className="text-xs text-ink-500 mt-1 break-all">{s.url}</div>
                    <div className="text-[11px] text-ink-400 mt-1">
                      {s.transport} · {s.toolCount} 个工具
                      {s.serverInfo?.name ? ` · ${s.serverInfo.name}${s.serverInfo.version ? ' v' + s.serverInfo.version : ''}` : ''}
                      {s.hasAuthHeader ? ' · 🔑 带鉴权' : ''}
                    </div>
                    {s.status === 'error' && s.lastError && <div className="text-[11px] text-rose-600 mt-1">{s.lastError}</div>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button size="sm" variant="ghost" loading={testingId === s.id} onClick={() => test(s.id)}>测试</Button>
                    <Button size="sm" variant="ghost" onClick={() => toggle(s)}>{s.enabled ? '禁用' : '启用'}</Button>
                    <Button size="sm" variant="ghost" onClick={() => remove(s)}>删除</Button>
                  </div>
                </div>
                {tools.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-cream-300">
                    <button onClick={() => setExpanded(expanded === s.id ? null : s.id)} className="text-xs text-claude-600 hover:underline">
                      {expanded === s.id ? '收起工具' : `查看 ${tools.length} 个工具`}
                    </button>
                    {expanded === s.id && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {tools.map((t) => (
                          <span key={t.name} className="px-2 py-0.5 text-[11px] rounded bg-cream-100 border border-cream-300 text-ink-600" title={t.description}>
                            {t.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <ResponsiveModal open={open} onClose={() => setOpen(false)} title="添加外部 MCP server" maxWidthClass="max-w-lg">
        <ModalBody className="space-y-4">
          <Field label="名称" hint="用于命名空间，工具会显示为 mcp_<名称>_<工具名>">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="deepwiki" autoFocus />
          </Field>
          <Field label="URL" hint="远端 MCP server 端点（streamable-HTTP）">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.deepwiki.com/mcp" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="传输">
              <select
                value={transport}
                onChange={(e) => setTransport(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-cream-50 border border-cream-400 rounded-lg text-sm text-ink-900 focus:outline-none focus:border-claude-500 focus:bg-white"
              >
                <option value="streamable_http">Streamable HTTP（推荐）</option>
                <option value="sse">SSE</option>
              </select>
            </Field>
            <Field label="鉴权头（可选）" hint="如 Bearer xxx">
              <Input value={authHeader} onChange={(e) => setAuthHeader(e.target.value)} placeholder="Bearer ..." />
            </Field>
          </div>
          <p className="text-[11px] text-ink-400">
            仅允许公网 http(s)（内网/回环地址会被 SSRF 防护拒绝）。保存后会立即尝试连接并缓存工具清单。
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>取消</Button>
          <Button onClick={create} loading={saving}>添加并连接</Button>
        </ModalFooter>
      </ResponsiveModal>
    </div>
  );
}
