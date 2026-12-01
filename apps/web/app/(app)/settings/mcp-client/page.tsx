'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Cable, ChevronDown, CircleAlert, ExternalLink, Pencil, Plus, RefreshCw, Search, ShieldCheck, Wrench } from 'lucide-react';
import { api, type McpPreset, type McpServer, type McpServerInput } from '@/lib/api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, Chip, Field, Input, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';
import { ModalBody, ModalFooter, ResponsiveModal } from '@/components/ui/responsive-modal';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';

const LINK_STYLE = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-white px-4 text-xs font-medium text-ink-700 shadow-soft hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude';
type ConnectionForm = { preset?: McpPreset; server?: McpServer };

export default function McpClientPage() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [presets, setPresets] = useState<McpPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<ConnectionForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const seq = useRef(0);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++seq.current;
    setLoading(true);
    try {
      const rows = await api.mcpServersList(signal);
      if (seq.current === version) { setServers(rows); setError(null); }
    } catch (cause) { if (seq.current === version && !signal?.aborted) setError(friendlyError(cause)); }
    finally { if (seq.current === version && !signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    api.mcpCatalog(controller.signal).then((rows) => { setPresets(rows); setCatalogError(false); }).catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => { controller.abort(); seq.current++; };
  }, [refresh, revision]);

  const runAction = async (server: McpServer, action: 'test' | 'toggle' | 'delete') => {
    if (busyRef.current) return;
    if (action === 'delete' && !(await confirmDialog({ title: `移除「${server.name}」？`, body: '工作站将移除该连接及缓存的工具清单。远程服务中的资料不受影响。', confirmText: '移除连接', danger: true }))) return;
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(`${server.id}:${action}`);
    try {
      if (action === 'test') {
        const result = await api.mcpServersTest(server.id);
        if (result.ok) toast.success(`握手成功，发现 ${result.toolCount} 个真实工具`);
        else toast.error(result.error || '握手失败，请检查连接配置');
      } else if (action === 'toggle') await api.mcpServersUpdate(server.id, { enabled: !server.enabled });
      else { await api.mcpServersDelete(server.id); toast.success('连接已移除'); }
      await refresh();
    } catch (cause) { toast.error(friendlyError(cause)); }
    finally { busyRef.current = false; setBusy(null); }
  };
  const needle = query.trim().toLowerCase();
  const filtered = servers.filter((server) => `${server.name} ${server.url} ${(server.tools ?? []).map((tool) => tool.name).join(' ')}`.toLowerCase().includes(needle));
  const connected = servers.filter((server) => server.enabled && server.status === 'connected');

  return <PageContainer width="wide">
    <PageHeader eyebrow="MODEL CONTEXT PROTOCOL" title="MCP 连接" subtitle="把真实文档、代码和业务系统接入 Agent。先验证连接，再将工具带入任务。" actions={<><Button variant="secondary" disabled={loading || !!busy} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />刷新</Button><Button disabled={!!busy} onClick={() => setForm({})}><Plus size={14} aria-hidden />自定义连接</Button></>} />

    <section className="material-card tone-mint mb-8 flex flex-col justify-between gap-5 p-6 sm:flex-row sm:items-center" aria-label="MCP 执行状态">
      <div className="flex items-start gap-4"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/80 text-ink-700 shadow-soft"><Cable size={23} aria-hidden /></span><div><h2 className="text-base font-semibold tracking-tight text-ink-900">从真实连接到可调用能力</h2><p className="mt-1 text-xs leading-6 text-ink-500">工具目录来自服务端握手。Agent 调用外部工具时，会先向你确认。</p></div></div>
      <div className="flex shrink-0 gap-6 text-ink-800"><div><p className="text-2xl font-semibold tabular-nums">{loading || error ? '—' : connected.length}</p><p className="mt-1 text-[11px] text-ink-500">已连接服务</p></div><div><p className="text-2xl font-semibold tabular-nums">{loading || error ? '—' : connected.reduce((sum, server) => sum + server.toolCount, 0)}</p><p className="mt-1 text-[11px] text-ink-500">已发现工具</p></div></div>
    </section>

    <section className="mb-8" aria-labelledby="mcp-recipes"><div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2 id="mcp-recipes" className="text-sm font-semibold text-ink-900">精选连接配方</h2><span className="text-[11px] text-ink-500">官方来源已核对 · 添加后进行真实握手</span></div>
      {catalogError ? <Card className="p-4 text-xs text-ink-500">连接配方读取失败。可以刷新重试，或填写自定义端点。</Card> : <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{presets.map((preset) => <Card key={preset.id} className="flex min-w-0 flex-col p-5"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-ink-800">{preset.name}</h3><Chip>{preset.auth.required ? '需要凭据' : preset.auth.kind === 'none' ? '无需凭据' : '可选凭据'}</Chip></div><p className="mt-3 flex-1 text-xs leading-6 text-ink-500">{preset.description}</p><div className="mt-4 flex items-center justify-between gap-3"><Button variant="secondary" size="sm" onClick={() => setForm({ preset })} disabled={!!busy}><Plus size={13} aria-hidden />配置连接</Button><a href={preset.documentationUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 text-[11px] text-ink-500 hover:text-ink-900">官方说明<ExternalLink size={12} aria-hidden /></a></div></Card>)}</div>}
    </section>

    <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center"><h2 className="text-sm font-semibold text-ink-900">我的服务 <span className="ml-2 font-normal text-ink-400">{servers.length}</span></h2><div className="relative w-full sm:w-72"><Search size={14} className="pointer-events-none absolute left-3 top-3 text-ink-400" aria-hidden /><Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索 MCP 服务或工具" placeholder="搜索服务或工具" className="pl-9" /></div></div>
    {loading ? <Card><LoadingRow label="读取 MCP 连接…" /></Card> : error ? <Card className="p-5" role="alert"><p className="flex items-center gap-2 text-sm font-medium text-ink-800"><CircleAlert size={16} aria-hidden />连接清单读取失败</p><p className="mt-2 text-xs leading-6 text-ink-500">{error}</p><Button className="mt-3" variant="secondary" size="sm" onClick={() => setRevision((value) => value + 1)}>重试</Button></Card> : !filtered.length ? <Card className="px-6 py-12 text-center"><Cable size={27} className="mx-auto text-ink-400" aria-hidden /><h3 className="mt-4 text-base font-semibold text-ink-800">{servers.length ? '没有匹配的服务' : '连接第一个 MCP 服务'}</h3><p className="mt-2 text-xs leading-6 text-ink-500">{servers.length ? '换一个服务名、地址或工具名试试。' : '从上方的公开文档服务开始，也可以接入自己的业务系统。'}</p></Card> : <div className="space-y-4">{filtered.map((server) => <Card key={server.id} className="overflow-hidden p-5 sm:p-6"><div className="flex flex-col justify-between gap-4 sm:flex-row"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-semibold text-ink-900">{server.name}</h3><ConnectionState server={server} /></div><p className="mt-2 break-all font-mono text-[11px] text-ink-500">{server.url}</p><p className="mt-2 text-[11px] leading-6 text-ink-400">Streamable HTTP · {server.toolCount} 个工具{server.serverInfo?.name ? ` · ${server.serverInfo.name}` : ''}{server.hasAuthHeader ? ' · 凭据已保存' : ''}</p></div><div className="flex shrink-0 flex-wrap gap-1"><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setForm({ server })}><Pencil size={12} aria-hidden />编辑</Button><Button variant="secondary" size="sm" disabled={!!busy} loading={busy === `${server.id}:test`} onClick={() => void runAction(server, 'test')}>重新握手</Button><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void runAction(server, 'toggle')}>{server.enabled ? '停用' : '启用'}</Button><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void runAction(server, 'delete')}>移除</Button></div></div>
      {server.lastError && <p role="alert" className="mt-3 break-words rounded-xl bg-rose-50 px-3 py-2 text-xs leading-6 text-rose-700">{server.lastError}</p>}
      {!!server.tools?.length && <details className="group mt-4 border-t border-cream-200 pt-4"><summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-1 text-xs text-ink-600 focus-visible:shadow-ringClaude"><ChevronDown size={13} className="group-open:rotate-180" aria-hidden />查看工具与参数</summary><div className="mt-3 max-h-[480px] space-y-2 overflow-y-auto">{server.tools.map((tool) => <details key={tool.name} className="rounded-xl bg-cream-100 p-4"><summary className="cursor-pointer break-all font-mono text-xs font-medium text-ink-700">{tool.name}</summary><p className="mt-2 text-xs leading-6 text-ink-500">{tool.description}</p><p className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-ink-500"><ShieldCheck size={13} aria-hidden />调用前确认 · {tool.annotations?.readOnlyHint === true ? '服务声明只读' : '服务未声明只读'}</p><pre className="mt-3 max-h-60 overflow-auto rounded-lg bg-white p-3 text-[11px] leading-5 text-ink-600">{JSON.stringify(tool.inputSchema ?? {}, null, 2)}</pre></details>)}</div></details>}
    </Card>)}</div>}
    <div className="mt-7 flex flex-wrap items-center justify-between gap-3 text-xs text-ink-500"><p className="flex items-center gap-2"><ShieldCheck size={14} aria-hidden />凭据仅在服务端使用。连接错误、停用或配置变化后，工具将退出任务清单。</p><Link href="/chat" className={LINK_STYLE}>在 Agent 中使用<Wrench size={13} aria-hidden /><ArrowRight size={13} aria-hidden /></Link></div>

    <ResponsiveModal open={form !== null} onClose={() => { if (!saving) setForm(null); }} title={form?.server ? '编辑 MCP 连接' : '添加 MCP 连接'} maxWidthClass="max-w-xl">{form && <McpConnectionForm key={form.server?.id ?? form.preset?.id ?? 'custom'} initial={form} onSaving={setSaving} onClose={() => setForm(null)} onSaved={() => { setForm(null); void refresh(); }} />}</ResponsiveModal>
  </PageContainer>;
}

function ConnectionState({ server }: { server: McpServer }) {
  if (!server.enabled) return <Chip>已停用</Chip>;
  if (server.status === 'connected') return <Chip tone="success">已连接</Chip>;
  if (server.status === 'needs_configuration') return <Chip>需重新配置</Chip>;
  if (server.status === 'error') return <Chip tone="danger">连接异常</Chip>;
  return <Chip>待验证</Chip>;
}

function McpConnectionForm({ initial, onSaving, onClose, onSaved }: { initial: ConnectionForm; onSaving: (saving: boolean) => void; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(initial.server?.name ?? initial.preset?.name ?? '');
  const [url, setUrl] = useState(initial.server?.url ?? initial.preset?.url ?? '');
  const [credential, setCredential] = useState('');
  const [clearCredential, setClearCredential] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingRef.current) return;
    if (!name.trim() || !url.trim()) { setError('请填写名称和 MCP 端点。'); return; }
    savingRef.current = true; setSaving(true); onSaving(true); setError(null);
    try {
      const body: McpServerInput = { name: name.trim(), url: url.trim(), transport: 'streamable_http', ...(credential.trim() ? { authHeader: credential.trim() } : clearCredential ? { authHeader: '' } : {}) };
      const result = initial.server ? await api.mcpServersUpdate(initial.server.id, body) : await api.mcpServersCreate(body);
      setCredential('');
      toast.success(result.status === 'connected' ? `已连接，发现 ${result.toolCount} 个工具` : '配置已保存，请重新握手验证连接');
      onSaved();
    } catch (cause) { setError(friendlyError(cause)); }
    finally { savingRef.current = false; setSaving(false); onSaving(false); }
  };
  return <form onSubmit={save}><ModalBody className="space-y-4"><Field label="连接名称"><Input aria-label="MCP 连接名称" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required disabled={saving} placeholder="例如：Microsoft Learn" /></Field><Field label="MCP 端点" hint="填写 Streamable HTTP 端点，而非网站首页。"><Input aria-label="MCP 端点" type="url" value={url} onChange={(event) => setUrl(event.target.value)} required disabled={saving} placeholder="https://mcp.example.com/mcp" /></Field><Field label={initial.server ? '替换 Authorization 凭据（可选）' : 'Authorization 凭据（可选）'} hint={initial.server ? '留空保留已保存的凭据。凭据不会回传至浏览器。' : initial.preset?.auth.required ? '此服务需要提供自己的凭据，例如 Bearer <token>。' : '公开文档服务可留空。按服务要求填写完整的 Authorization 值。'}><Input aria-label="Authorization 凭据" type="password" autoComplete="new-password" value={credential} onChange={(event) => { setCredential(event.target.value); setClearCredential(false); }} disabled={saving} placeholder="Bearer …" /></Field>{initial.server?.hasAuthHeader && <label className="flex min-h-9 items-center gap-2 text-xs text-ink-500"><input type="checkbox" checked={clearCredential} onChange={(event) => { setClearCredential(event.target.checked); if (event.target.checked) setCredential(''); }} disabled={saving} className="h-4 w-4 accent-ink-900" />清除已保存的凭据</label>}<p className="text-xs leading-6 text-ink-500">配置使用真实 MCP 握手，工具调用仍由 Agent 展示确认。SSE 旧传输请在服务端升级为 Streamable HTTP。</p>{error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-xs leading-6 text-rose-700">{error}</p>}</ModalBody><ModalFooter><Button type="button" variant="ghost" disabled={saving} onClick={onClose}>取消</Button><Button type="submit" loading={saving}>{initial.server ? '保存配置' : '保存并连接'}</Button></ModalFooter></form>;
}
