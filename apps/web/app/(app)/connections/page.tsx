'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Cable, ChevronDown, CircleAlert, Download, FlaskConical, KeyRound, Pencil, Plus, RefreshCw, Search, Server, Trash2 } from 'lucide-react';
import { gatewayApi, type GatewayConnection, type GatewayConnectionInput, type GatewayProtocol, type ModelProviderPreset } from '@/lib/workstation-api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, Chip, Field, Input, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';
import { ModalBody, ModalFooter, ResponsiveModal } from '@/components/ui/responsive-modal';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { ConnectionStatus, formatTime, protocolLabel } from '@/components/workstation/connection-status';
import { ModelCapabilitiesEditor } from './model-capabilities-editor';

type Template = { id: string; name: string; source: string; protocol: GatewayProtocol; baseUrl: string; description: string };
const TEMPLATES: Template[] = [
  { id: 'openai', name: 'OpenAI 兼容', source: 'custom', protocol: 'openai_chat_completions', baseUrl: '', description: '聚合网关、自建代理或云端兼容端点' },
  { id: 'anthropic', name: 'Anthropic 兼容', source: 'custom', protocol: 'anthropic_messages', baseUrl: '', description: '支持 Messages 与工具调用的端点' },
  { id: 'sub2api', name: 'Sub2API', source: 'sub2api', protocol: 'openai_chat_completions', baseUrl: '', description: '填写已部署的 Sub2API 服务地址' },
  { id: 'magpie', name: 'Magpie', source: 'magpie', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1:3425/v1', description: '连接已启动的本地 Magpie 网关' },
  { id: 'cc-switch', name: 'CC Switch', source: 'cc-switch', protocol: 'openai_chat_completions', baseUrl: 'http://127.0.0.1:15721/v1', description: '连接已启用的 CC Switch 本地代理' },
];
const LINK_CLASS = 'inline-flex min-h-10 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-medium text-ink-700 shadow-sm hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude';
const TEMPLATE_TONES = ['tone-lavender', 'tone-peach', 'tone-mint', 'tone-butter', 'tone-lavender'];

function exportConnection(connection: GatewayConnection) {
  try {
    const content = {
      format: 'neptune-model-connection',
      schemaVersion: 1,
      connection: {
        name: connection.name,
        source: connection.source,
        protocol: connection.protocol,
        baseUrl: connection.baseUrl,
        defaultModel: connection.defaultModel,
        modelConfigs: connection.modelCapabilities?.map(({ modelId, toolCalling, vision, contextWindowTokens, maxInputTokens, maxOutputTokens, reasoningEffort, enableThinking, outputTokenParameter }) => ({
          modelId, ...(toolCalling !== null ? { toolCalling } : {}), ...(vision !== null ? { vision } : {}),
          contextWindowTokens, maxInputTokens, maxOutputTokens, reasoningEffort, enableThinking, outputTokenParameter,
        })),
      },
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${connection.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80)}.connection.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success('已导出工作站连接配置，不包含 API 密钥');
  } catch (error) { toast.error(friendlyError(error)); }
}

export default function ConnectionsPage() {
  const [providers, setProviders] = useState<ModelProviderPreset[]>([]);
  const [connections, setConnections] = useState<GatewayConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<{ connection?: GatewayConnection; template?: Template } | null>(null);
  const [formSaving, setFormSaving] = useState(false);
  const [capabilityForm, setCapabilityForm] = useState<{ connection: GatewayConnection; modelId: string } | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<{ id: string; action: string } | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const busyRef = useRef(false);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const rows = await gatewayApi.listConnections();
      if (seq === loadSeq.current) setConnections(Array.isArray(rows) ? rows : []);
    } catch (error) {
      if (seq === loadSeq.current) setLoadError(friendlyError(error));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); return () => { loadSeq.current++; }; }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    gatewayApi.providers(controller.signal).then((data) => setProviders(data.providers)).catch(() => {});
    return () => controller.abort();
  }, []);
  const replaceConnection = (connection: GatewayConnection) => {
    setConnections((current) => current.some((row) => row.id === connection.id)
      ? current.map((row) => row.id === connection.id ? connection : row)
      : [...current, connection]);
  };

  const runAction = async (connection: GatewayConnection, action: 'discover' | 'test' | 'tool-test' | 'toggle' | 'delete') => {
    if (busyRef.current) return;
    if (action === 'delete' && !(await confirmDialog({ title: `删除「${connection.name}」？`, body: '该连接将从模型选择器移除。上游账户和服务不会受影响。', confirmText: '删除连接', danger: true }))) return;
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy({ id: connection.id, action });
    setResults((current) => { const next = { ...current }; delete next[connection.id]; return next; });
    try {
      if (action === 'delete') {
        await gatewayApi.deleteConnection(connection.id);
        setConnections((current) => current.filter((row) => row.id !== connection.id));
        toast.success('连接已删除');
      } else if (action === 'toggle') {
        replaceConnection(await gatewayApi.updateConnection(connection.id, { enabled: !connection.enabled }));
        toast.success(connection.enabled ? '连接已停用' : '连接已启用');
      } else {
        const result = action === 'discover' ? await gatewayApi.discoverModels(connection.id) : await gatewayApi.testConnection(connection.id, selectedModels[connection.id] || connection.defaultModel || undefined, action === 'tool-test');
        replaceConnection(result.connection);
        const ok = action === 'discover' ? Array.isArray(result.models) && result.models.length > 0 : result.connection.health === 'ok';
        const message = `${result.message}${typeof result.latencyMs === 'number' ? ` · ${result.latencyMs.toLocaleString()} ms` : ''}`;
        setResults((current) => ({ ...current, [connection.id]: { ok, message } }));
        if (ok) toast.success(action === 'discover' ? `已发现 ${(result.models ?? result.connection.models ?? []).length} 个模型` : action === 'tool-test' ? '工具闭环测试通过' : '真实生成测试通过');
        else toast.error(result.message);
      }
    } catch (error) {
      const message = friendlyError(error);
      setResults((current) => ({ ...current, [connection.id]: { ok: false, message } }));
      toast.error(message);
      // Failed probes can still persist health information on the server.
      if (action === 'test' || action === 'tool-test' || action === 'discover') {
        try {
          const rows = await gatewayApi.listConnections();
          if (Array.isArray(rows)) setConnections(rows);
        } catch { /* Keep the actionable probe error if the refresh also fails. */ }
      }
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const needle = query.trim().toLowerCase();
  const filtered = connections.filter((connection) => [connection.name, connection.source, connection.baseUrl, connection.defaultModel, ...(connection.models ?? [])].filter(Boolean).join(' ').toLowerCase().includes(needle));

  return (
    <PageContainer width="wide">
      <PageHeader eyebrow="CONNECTIONS" title="模型与连接" subtitle="统一管理模型网关，为 Agent 选择你自己的模型和服务。" actions={<><Button variant="secondary" onClick={() => void load()} disabled={loading || !!busy}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />刷新</Button><Button onClick={() => setForm({})} disabled={!!busy}><Plus size={15} aria-hidden />添加连接</Button></>} />

      <nav aria-label="连接类型" className="material-inset mb-8 flex w-fit max-w-full flex-wrap items-center gap-1 rounded-full p-1.5">
        <Link href="/connections" aria-current="page" className="inline-flex min-h-10 items-center gap-2 rounded-full bg-white px-4 text-xs font-medium text-ink-900 shadow-sm"><Server size={14} aria-hidden />模型网关</Link>
        <Link href="/settings/mcp-client" className="inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs text-ink-500 hover:bg-white/60 hover:text-ink-900"><Cable size={14} aria-hidden />MCP 工具<ArrowRight size={12} aria-hidden /></Link>
        <Link href="/extensions" className="inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs text-ink-500 hover:bg-white/60 hover:text-ink-900">扩展与桌面工具<ArrowRight size={12} aria-hidden /></Link>
      </nav>

      <section className="mb-8" aria-label="连接模板">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold text-ink-800">快速配置</h2><span className="text-[11px] text-ink-400">选择模板后，填写你已部署的服务</span></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{(providers.length ? providers : TEMPLATES).map((template, index) => <button key={template.id} type="button" onClick={() => setForm({ template })} disabled={!!busy} className={`material-card ${TEMPLATE_TONES[index % TEMPLATE_TONES.length]} group min-h-32 p-5 text-left transition-transform duration-200 motion-safe:hover:-translate-y-0.5 focus-visible:outline-none focus-visible:shadow-ringClaude disabled:opacity-50`}><span className="flex items-center justify-between gap-2 text-sm font-semibold text-ink-800">{template.name}<span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/80 shadow-sm"><Plus size={14} className="text-ink-600 group-hover:text-ink-900" aria-hidden /></span></span><span className="mt-3 block text-[11px] leading-5 text-ink-500">{template.description}</span><span className="mt-3 block text-[10px] text-ink-400">{protocolLabel(template.protocol)}</span></button>)}</div>
      </section>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><h2 className="text-sm font-semibold text-ink-900">我的连接</h2>{!loading && !loadError && <Chip>{connections.length}</Chip>}</div><div className="relative w-full sm:w-72"><Search size={14} className="pointer-events-none absolute left-3 top-3 text-ink-400" aria-hidden /><Input type="search" aria-label="搜索连接或模型" placeholder="搜索连接、地址或模型" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" /></div></div>

      {loadError ? <Card className="p-5" role="alert"><p className="flex items-center gap-2 text-sm font-medium text-ink-800"><CircleAlert size={16} className="text-ink-400" aria-hidden />模型连接加载失败</p><p className="mt-2 break-words text-xs leading-5 text-ink-500">{loadError}</p><Button variant="secondary" size="sm" onClick={() => void load()} className="mt-3">重试</Button></Card> : loading ? <Card><LoadingRow label="正在同步模型连接…" /></Card> : !connections.length ? (
        <Card className="flex flex-col items-center px-6 py-14 text-center"><span className="material-inset mb-5 flex h-16 w-16 items-center justify-center rounded-[20px] text-ink-600"><Cable size={26} aria-hidden /></span><h3 className="text-lg font-semibold tracking-tight text-ink-800">连接你的第一个模型服务</h3><p className="mt-2 max-w-md text-xs leading-6 text-ink-500">可以添加多个网关和同协议连接，分别发现模型、设置默认模型，再在 Agent 中选择。</p><Button onClick={() => setForm({})} className="mt-6"><Plus size={14} aria-hidden />添加模型连接</Button></Card>
      ) : !filtered.length ? <Card className="px-5 py-10 text-center"><p className="text-sm text-ink-700">没有找到匹配的连接</p><Button variant="ghost" size="sm" onClick={() => setQuery('')} className="mt-2">清除搜索</Button></Card> : (
        <div className="space-y-5">{filtered.map((connection) => {
          const pending = busy?.id === connection.id ? busy.action : null;
          const result = results[connection.id];
          const models = Array.from(new Set(connection.models ?? []));
          const capabilityByModel = new Map(connection.modelCapabilities?.map((entry) => [entry.modelId, entry]));
          return <Card key={connection.id} className="overflow-hidden"><div className="p-6"><div className="flex flex-col justify-between gap-4 sm:flex-row"><div className="flex min-w-0 items-start gap-4"><span className={`material-card ${connection.protocol === 'anthropic_messages' ? 'tone-peach' : 'tone-lavender'} flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-ink-700`}><Server size={21} aria-hidden /></span><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="break-words text-base font-semibold tracking-tight text-ink-900">{connection.name}</h3><ConnectionStatus connection={connection} /></div><p className="mt-1.5 text-[11px] text-ink-500">{connection.source || '自定义连接'}<span className="mx-1.5 text-ink-300">/</span>{protocolLabel(connection.protocol)}</p><p className="mt-2 break-all font-mono text-[11px] leading-5 text-ink-500">{connection.baseUrl}</p></div></div><div className="flex shrink-0 flex-wrap items-start gap-1"><Button variant="ghost" size="sm" onClick={() => setForm({ connection })} disabled={!!busy} aria-label={`编辑 ${connection.name}`}><Pencil size={13} aria-hidden />编辑</Button><Button variant="ghost" size="sm" onClick={() => void runAction(connection, 'toggle')} disabled={!!busy} loading={pending === 'toggle'}>{connection.enabled ? '停用' : '启用'}</Button><Button variant="ghost" size="sm" onClick={() => void runAction(connection, 'delete')} disabled={!!busy} loading={pending === 'delete'} aria-label={`删除 ${connection.name}`} className="text-ink-400 hover:text-red-700"><Trash2 size={14} aria-hidden /></Button></div></div>
            <div className="material-inset mt-6 grid gap-4 rounded-2xl p-4 sm:grid-cols-3"><div><div className="text-[10px] font-medium text-ink-400">默认模型</div><div className="mt-1.5 break-all font-mono text-xs text-ink-700">{connection.defaultModel || <span className="font-sans text-ink-400">尚未设置</span>}</div></div><div><div className="text-[10px] font-medium text-ink-400">API 密钥</div><div className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-xs text-ink-600"><KeyRound size={12} aria-hidden />{connection.keyHint || '未配置密钥'}</div></div><div><div className="text-[10px] font-medium text-ink-400">最近验证</div><div className="mt-1.5 text-xs tabular-nums text-ink-600">{formatTime(connection.lastTestedAt)}</div></div></div>
            {connection.lastError && !result && <p className="mt-3 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-700" role="alert">{connection.lastError}</p>}
            {result && <p className={`mt-3 break-words rounded-md border px-3 py-2 text-xs leading-5 ${result.ok ? 'border-claude-200 bg-claude-50 text-claude-700' : 'border-red-200 bg-red-50 text-red-700'}`} role={result.ok ? 'status' : 'alert'}>{result.message}</p>}
          </div>
          <div className="mx-3 mb-3 flex flex-col gap-3 rounded-2xl bg-cream-100/70 px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-ink-500">{models.length} 个配置的模型</span>
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" size="sm" onClick={() => exportConnection(connection)} title="导出工作站连接格式 v1 JSON，不包含 API 密钥"><Download size={13} aria-hidden />导出配置</Button>
                <Button variant="secondary" size="sm" loading={pending === 'discover'} disabled={!!busy} onClick={() => void runAction(connection, 'discover')}><RefreshCw size={13} aria-hidden />发现模型</Button>
                {models.length > 0 && <select aria-label={`${connection.name} 的验证模型`} value={selectedModels[connection.id] || connection.defaultModel || models[0]} disabled={!!busy} onChange={(event) => setSelectedModels((current) => ({ ...current, [connection.id]: event.target.value }))} className="h-8 max-w-[220px] rounded-md border border-cream-400 bg-white px-2 text-xs text-ink-700">{models.map((model) => <option key={model} value={model}>{model}</option>)}</select>}
                <Button variant="secondary" size="sm" loading={pending === 'test'} disabled={!!busy} onClick={() => void runAction(connection, 'test')} title="对选中模型发送真实的短生成请求，可能产生上游费用"><FlaskConical size={13} aria-hidden />生成测试</Button>
                <Button variant="secondary" size="sm" loading={pending === 'tool-test'} disabled={!!busy} onClick={() => void runAction(connection, 'tool-test')} title="验证模型调用本地 echo 后，能否读取结果并继续回复；包含两次模型请求，可能产生上游费用"><FlaskConical size={13} aria-hidden />工具闭环测试</Button>
              </div>
            </div>
            {models.length > 0 && <details className="group"><summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs text-ink-600 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"><ChevronDown size={13} className="transition-transform group-open:rotate-180" aria-hidden />模型能力与上下文配置</summary><div className="mt-3 max-h-80 space-y-2 overflow-y-auto">{models.map((model) => {
              const capability = capabilityByModel.get(model);
              return <div key={model} className="flex flex-wrap items-center gap-2 rounded-lg border border-cream-400 bg-white px-3 py-2"><span className="min-w-0 flex-1 break-all font-mono text-[11px] text-ink-700">{model}</span><span className="text-[10px] text-ink-500">{capability?.toolCallingVerified ? '工具闭环已验证' : capability?.toolCalling === false ? '不支持工具' : capability?.toolProbeStatus === 'failed' ? '工具验证失败' : capability?.toolCalling === true ? '声明支持工具 · 待验证' : '工具能力未知'}{capability?.contextWindowTokens ? ` · ${capability.contextWindowTokens.toLocaleString()} 上下文` : ''}</span><Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setCapabilityForm({ connection, modelId: model })}>配置</Button></div>;
            })}</div></details>}
            <p className="text-[10px] leading-4 text-ink-400">导出文件使用工作站连接格式，不含凭据。接入桌面客户端时，请按客户端要求填写密钥。</p>
          </div>
          </Card>;
        })}</div>
      )}

      <div className="material-card tone-butter mt-8 grid gap-6 p-6 text-xs leading-6 text-ink-500 md:grid-cols-2"><p><span className="font-semibold text-ink-700">关于验证</span><br />“发现模型”读取上游模型清单。“生成测试”对所选模型发起一次真实短生成请求；“工具闭环测试”对所选模型发起两次请求，验证工具调用及结果续答。两项测试均可能产生上游费用。</p><p><span className="font-semibold text-ink-700">关于本地服务</span><br />地址由 API 服务访问。Docker 中的 127.0.0.1 指向容器；连接用户电脑上的代理需要配置可达地址，并由部署方设置 <code className="break-all font-mono text-[11px] text-ink-600">MODEL_GATEWAY_ALLOWED_ORIGINS</code> 允许精确来源。<Link href="/extensions" className="ml-1 inline-flex items-center gap-1 text-ink-800 hover:underline">查看接入说明<ArrowRight size={11} aria-hidden /></Link></p></div>
      <div className="mt-5 flex flex-wrap gap-2"><Link href="/chat" className={LINK_CLASS}>回到 Agent 任务<ArrowRight size={13} aria-hidden /></Link><Link href="/settings/byok" className={LINK_CLASS}>原有 BYOK 配置<ArrowRight size={13} aria-hidden /></Link></div>

      <ResponsiveModal open={form !== null} onClose={() => { if (!formSaving) setForm(null); }} title={form?.connection ? '编辑模型连接' : '添加模型连接'} maxWidthClass="max-w-xl">
        {form !== null && <ConnectionForm key={form.connection?.id ?? form.template?.id ?? 'new'} connection={form.connection} template={form.template} onSavingChange={setFormSaving} onClose={() => setForm(null)} onSaved={(connection) => { replaceConnection(connection); setLoadError(null); setForm(null); }} />}
      </ResponsiveModal>
      <ResponsiveModal open={capabilityForm !== null} onClose={() => { if (!formSaving) setCapabilityForm(null); }} title="模型能力与上下文" maxWidthClass="max-w-xl">
        {capabilityForm && <ModelCapabilitiesEditor key={`${capabilityForm.connection.id}:${capabilityForm.modelId}`} connection={capabilityForm.connection} modelId={capabilityForm.modelId} onSavingChange={setFormSaving} onClose={() => setCapabilityForm(null)} onSaved={(connection) => { replaceConnection(connection); setCapabilityForm(null); toast.success('模型配置已保存，请重新验证工具能力'); }} />}
      </ResponsiveModal>
    </PageContainer>
  );
}

function ConnectionForm({ connection, template, onClose, onSaved, onSavingChange }: { connection?: GatewayConnection; template?: Template; onClose: () => void; onSaved: (connection: GatewayConnection) => void; onSavingChange: (saving: boolean) => void }) {
  const [name, setName] = useState(connection?.name ?? (template && template.source !== 'custom' ? template.name : ''));
  const [source, setSource] = useState(connection?.source ?? template?.source ?? 'custom');
  const [protocol, setProtocol] = useState<GatewayProtocol>(connection?.protocol ?? template?.protocol ?? 'openai_chat_completions');
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? template?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [defaultModel, setDefaultModel] = useState(connection?.defaultModel ?? '');
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    setError(null);
    try {
      const url = new URL(baseUrl.trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
      if (url.username || url.password) { setError('服务地址不能包含用户名或密码，请使用 API Key 字段。'); return; }
    } catch { setError('请输入完整的 HTTP 或 HTTPS 服务地址。'); return; }
    if (!name.trim()) { setError('请给连接起一个名称。'); return; }
    submitting.current = true;
    setSaving(true);
    onSavingChange(true);
    try {
      const body: GatewayConnectionInput = { name: name.trim(), source: source.trim() || 'custom', protocol, baseUrl: baseUrl.trim(), defaultModel: defaultModel.trim() || null, enabled };
      if (apiKey.trim()) body.apiKey = apiKey.trim();
      const saved = connection ? await gatewayApi.updateConnection(connection.id, body) : await gatewayApi.createConnection(body);
      setApiKey('');
      toast.success(connection ? '连接已更新' : '连接已添加');
      onSaved(saved);
    } catch (cause) { setError(friendlyError(cause)); }
    finally { submitting.current = false; setSaving(false); onSavingChange(false); }
  };

  return <form onSubmit={save}><ModalBody className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><Field label="连接名称"><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：我的开发网关" required maxLength={80} disabled={saving} /></Field><Field label="来源"><Input value={source} onChange={(event) => setSource(event.target.value)} placeholder="custom / sub2api / magpie" maxLength={60} disabled={saving} /></Field></div><Field label="接口协议"><select value={protocol} onChange={(event) => setProtocol(event.target.value as GatewayProtocol)} disabled={saving} className="h-9 w-full rounded-md border border-cream-400 bg-cream-100 px-3 text-sm text-ink-800 focus:border-claude-500 focus:outline-none focus:shadow-ringClaude"><option value="openai_chat_completions">OpenAI Chat Completions</option><option value="anthropic_messages">Anthropic Messages</option><option value="openai_responses">OpenAI Responses</option></select></Field><Field label="服务地址" hint="使用上游服务提供的 Base URL；OpenAI 兼容服务通常包含 /v1。"><Input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={protocol === 'anthropic_messages' ? 'https://api.anthropic.com' : 'https://your-gateway.example.com/v1'} required autoComplete="url" disabled={saving} /></Field><Field label={connection ? '替换 API Key（可选）' : 'API Key（可选）'} hint={connection ? `留空保留现有密钥。当前：${connection.keyHint || '未配置密钥'}。` : '仅在需要鉴权时填写。保存后仅返回脱敏提示。'}><Input type="password" value={apiKey} onChange={(event) => setApiKey(event.target.value)} autoComplete="new-password" placeholder={connection ? '留空保留现有密钥' : '输入上游服务的 API Key'} disabled={saving} /></Field><Field label="默认模型（可选）" hint="可在保存后发现模型；上游不支持发现时，也可以手动填写模型 ID。"><Input value={defaultModel} onChange={(event) => setDefaultModel(event.target.value)} placeholder="例如：模型服务返回的 model ID" list="connection-model-suggestions" disabled={saving} /></Field><datalist id="connection-model-suggestions">{(connection?.models ?? []).map((model) => <option value={model} key={model} />)}</datalist><label className="flex min-h-9 cursor-pointer items-center gap-2 text-xs text-ink-600"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={saving} className="h-4 w-4 accent-ink-900" />在 Agent 模型选择器中启用此连接</label>{"docsUrl" in (template ?? {}) && <a href={(template as ModelProviderPreset).docsUrl} target="_blank" rel="noreferrer" className="inline-block text-xs text-ink-600 underline">查看供应商官方接入说明</a>}{error && <p className="break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-5 text-red-700" role="alert">{error}</p>}</ModalBody><ModalFooter><Button variant="ghost" type="button" disabled={saving} onClick={onClose}>取消</Button><Button type="submit" loading={saving}>保存连接</Button></ModalFooter></form>;
}
