'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowDownToLine, ArrowUpRight, Check, FileText, GitBranch, MessageSquare, Network, RefreshCw, Search, Sparkles } from 'lucide-react';
import { api, request } from '@/lib/api';
import { Button, Input, PageContainer, PageHeader, Spinner } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

type Conversation = { id: string; title: string | null; lastMessageAt: string | null };
type GraphNode = { id: string; label: string; summary: string; type: string; stance: string; status: string; sourceIds: string[]; parentId: string | null; note: string; importance: number };
type Graph = {
  schemaVersion: 2; id: string; title: string; mode: 'outline' | 'ai'; description: string;
  nodes: GraphNode[]; edges: Array<{ id: string; source: string; target: string; type: string; label: string }>;
  messages: Array<{ id: string; role: string; content: string }>;
  analysis?: { model: string; warnings: string[] };
};
type ServiceStatus = { configured: boolean; reachable: boolean; aiConfigured: boolean; message: string; version?: string };
const typeNames: Record<string, string> = { topic: '主题', claim: '观点', evidence: '依据', question: '问题', action: '行动' };
const stanceNames: Record<string, string> = { user: '你的观点', ai: 'Agent 建议', shared: '共同观点', unknown: '待确认归属' };
const statusNames: Record<string, string> = { confirmed: '已确认', proposed: '建议', rejected: '已否定', revised: '已修正', open: '待核查' };
const nodeSurfaces: Record<string, string> = { topic: 'tone-lavender', claim: 'tone-butter', evidence: 'tone-mint', question: 'tone-peach', action: 'tone-mint' };

function download(value: unknown, filename: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A source-linked canvas: every selectable statement has an adjacent original-text inspector. */
function GraphCanvas({ graph, selectedId, onSelect }: { graph: Graph; selectedId: string | null; onSelect: (id: string) => void }) {
  const layout = useMemo(() => {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const columns = new Map<number, number>();
    const positions = new Map<string, { x: number; y: number }>();
    for (const node of graph.nodes) {
      let depth = 0; let parent = node.parentId;
      const seen = new Set([node.id]);
      while (parent && !seen.has(parent) && depth < 6) { seen.add(parent); depth++; parent = byId.get(parent)?.parentId ?? null; }
      const row = columns.get(depth) ?? 0; columns.set(depth, row + 1);
      positions.set(node.id, { x: 32 + depth * 320, y: 32 + row * 132 });
    }
    return { positions, width: Math.max(640, ...Array.from(positions.values(), (p) => p.x + 312)), height: Math.max(440, ...Array.from(positions.values(), (p) => p.y + 132)) };
  }, [graph]);
  return (
    <div className="material-inset h-[480px] overflow-auto lg:h-[600px]" aria-label="知识图谱画布" style={{ backgroundImage: 'radial-gradient(rgb(var(--border) / .65) 1px, transparent 1px)', backgroundSize: '24px 24px' }}>
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg className="pointer-events-none absolute inset-0 text-ink-300" width={layout.width} height={layout.height} aria-hidden="true">
          {graph.edges.map((edge) => {
            const a = layout.positions.get(edge.source), b = layout.positions.get(edge.target);
            if (!a || !b) return null;
            const active = edge.source === selectedId || edge.target === selectedId;
            return <path key={edge.id} d={`M${a.x + 272},${a.y + 48} C${a.x + 304},${a.y + 48} ${b.x - 32},${b.y + 48} ${b.x},${b.y + 48}`} fill="none" stroke={active ? 'rgb(var(--accent) / .55)' : 'currentColor'} strokeWidth={active ? 1.5 : 1} />;
          })}
        </svg>
        {graph.nodes.map((node) => {
          const position = layout.positions.get(node.id)!;
          return <button key={node.id} type="button" onClick={() => onSelect(node.id)} aria-pressed={selectedId === node.id} className={cn('material-card absolute flex h-[100px] w-[272px] flex-col p-4 text-left transition-colors', nodeSurfaces[node.type], selectedId === node.id ? 'outline outline-2 outline-offset-2 outline-ink-400' : 'hover:outline hover:outline-2 hover:outline-white')} style={{ left: position.x, top: position.y }}>
            <span className="mb-2 flex w-full items-center justify-between gap-2 text-[10px] font-medium text-ink-500"><span className="flex items-center gap-1.5"><GitBranch size={12} />{typeNames[node.type] ?? node.type}</span><span className="rounded-full bg-white/60 px-2 py-0.5">{node.sourceIds.length} 条引用</span></span>
            <span className="line-clamp-2 text-[13px] font-medium leading-5 text-ink-800">{node.label}</span>
          </button>;
        })}
      </div>
    </div>
  );
}

export default function KnowledgeGraphPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversation, setSelectedConversation] = useState('');
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingProject, setExportingProject] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'outline' | 'ai'>('outline');
  const [graph, setGraph] = useState<Graph | null>(null);
  const [engine, setEngine] = useState<'workstation' | 'chatgraph'>('workstation');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [view, setView] = useState<'canvas' | 'list'>('canvas');
  const generation = useRef(0);

  const check = useCallback(async () => {
    setChecking(true);
    try { setStatus(await request<ServiceStatus>('/workstation-apps/chatgraph/status')); }
    catch { setStatus({ configured: false, reachable: false, aiConfigured: false, message: '知识服务状态暂时无法读取' }); }
    finally { setChecking(false); }
  }, []);

  useEffect(() => {
    let active = true;
    void check();
    api.listConversations().then((rows) => {
      if (!active) return;
      const list = Array.isArray(rows) ? rows : [];
      const requested = new URLSearchParams(window.location.search).get('c');
      setConversations(list); setSelectedConversation(list.some((item) => item.id === requested) ? requested! : list[0]?.id ?? '');
    }).catch(() => { if (active) setError('会话暂时无法加载，请稍后刷新。'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; generation.current++; };
  }, [check]);

  const visibleConversations = conversations.filter((item) => (item.title || '未命名会话').toLowerCase().includes(query.toLowerCase()));
  const selectedNode = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const sources = selectedNode ? graph!.messages.filter((message) => selectedNode.sourceIds.includes(message.id)) : [];

  const generate = async () => {
    const seq = ++generation.current;
    setBusy(true); setError('');
    try {
      if (mode === 'outline' && !status?.reachable) {
        const local = await request<Graph>(`/workstation-apps/chatgraph/project/${encodeURIComponent(selectedConversation)}`);
        if (seq !== generation.current) return;
        setGraph(local); setEngine('workstation'); setSelectedNodeId(local.nodes[0]?.id ?? null);
        return;
      }
      const result = await request<{ graph: Graph }>('/workstation-apps/chatgraph/import', { method: 'POST', body: JSON.stringify({ conversationId: selectedConversation, mode }) });
      if (seq !== generation.current) return;
      setGraph(result.graph); setEngine('chatgraph'); setSelectedNodeId(result.graph.nodes[0]?.id ?? null);
    } catch (cause) { if (seq === generation.current) setError(cause instanceof Error ? cause.message : '图谱生成失败，请稍后重试。'); }
    finally { if (seq === generation.current) setBusy(false); }
  };

  const exportSource = async () => {
    setExporting(true); setError('');
    try {
      const result = await request<unknown>(`/workstation-apps/chatgraph/export/${encodeURIComponent(selectedConversation)}`);
      download(result, `neptune-conversation-${selectedConversation}.json`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导出失败。'); }
    finally { setExporting(false); }
  };

  const exportProject = async () => {
    setExportingProject(true); setError('');
    try {
      const result = await request<Graph>(`/workstation-apps/chatgraph/project/${encodeURIComponent(selectedConversation)}`);
      download(result, `chatgraph-${result.id}.json`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导出失败。'); }
    finally { setExportingProject(false); }
  };

  return <PageContainer width="fluid">
    <PageHeader title="知识图谱" subtitle="把一次对话，变成有来源、可继续积累的知识。" actions={<Link href="/extensions" className="material-card flex h-10 items-center gap-2 rounded-full px-4 text-xs font-medium text-ink-600 hover:text-ink-900">扩展中心<ArrowUpRight size={14} /></Link>} />
    <div className="material-inset mb-6 flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-full py-1.5 pl-4 pr-2 text-xs text-ink-500" role="status">
      <span className={cn('h-1.5 w-1.5 rounded-full', status?.reachable ? 'bg-claude-500' : 'bg-ink-300')} />
      <span>{checking ? '检查知识服务…' : status?.message ?? '读取服务状态…'}</span>
      {status?.version && <span className="text-ink-400">ChatGraph {status.version}</span>}
      <button type="button" aria-label="重新检查知识服务" disabled={checking} onClick={() => void check()} className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 shadow-sm hover:bg-white disabled:opacity-40"><RefreshCw size={13} className={checking ? 'animate-spin' : ''} /></button>
    </div>
    {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="material-card tone-lavender min-w-0 p-5">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-xs font-semibold text-ink-700">从会话开始</h2><span className="text-[11px] tabular-nums text-ink-400">{conversations.length} 个会话</span></div>
        <div className="relative mb-3"><Search size={14} className="absolute left-3 top-3 text-ink-400" /><Input aria-label="搜索会话" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索会话" className="pl-9" /></div>
        <div className="max-h-64 space-y-1.5 overflow-y-auto xl:max-h-[400px]">
          {loading && <div className="flex items-center gap-2 p-3 text-xs text-ink-400"><Spinner size={14} />加载会话…</div>}
          {!loading && !visibleConversations.length && <p className="px-1 py-5 text-xs leading-5 text-ink-400">{query ? '没有匹配的会话。' : <>还没有会话。<Link href="/chat" className="ml-1 text-claude-600 hover:underline">开始一个任务</Link></>}</p>}
          {visibleConversations.map((item) => <button key={item.id} type="button" disabled={busy} onClick={() => { setSelectedConversation(item.id); setGraph(null); setSelectedNodeId(null); setError(''); }} aria-pressed={selectedConversation === item.id} className={cn('flex min-h-12 w-full items-start gap-2.5 rounded-2xl px-3 py-3 text-left text-xs disabled:opacity-50', selectedConversation === item.id ? 'bg-white/90 text-ink-900 shadow-sm' : 'text-ink-500 hover:bg-white/50 hover:text-ink-800')}><MessageSquare size={14} className="mt-0.5 shrink-0" /><span className="min-w-0 flex-1 break-words leading-5">{item.title || '未命名会话'}</span>{selectedConversation === item.id && <Check size={13} className="mt-0.5 shrink-0 text-ink-700" />}</button>)}
        </div>
        <div className="mt-5 rounded-2xl bg-white/55 p-4 shadow-sm">
          <span className="text-xs font-medium text-ink-700">整理方式</span>
          <div className="material-inset mt-3 grid grid-cols-2 gap-1 rounded-full p-1" role="group" aria-label="整理方式">
            <button type="button" disabled={busy} onClick={() => setMode('outline')} aria-pressed={mode === 'outline'} className={cn('h-9 rounded-full text-[11px]', mode === 'outline' ? 'bg-white font-medium text-ink-900 shadow-sm' : 'text-ink-500')}>原文整理</button>
            <button type="button" disabled={busy || !status?.aiConfigured} onClick={() => setMode('ai')} aria-pressed={mode === 'ai'} className={cn('flex h-9 items-center justify-center gap-1 rounded-full text-[11px] disabled:opacity-40', mode === 'ai' ? 'bg-white font-medium text-ink-900 shadow-sm' : 'text-ink-500')}><Sparkles size={12} />AI 结构化</button>
          </div>
          <p className="mt-2 min-h-10 text-[11px] leading-5 text-ink-400">{mode === 'outline' ? '按发言顺序组织原文，不调用模型；一次最多 199 条文字消息。' : '使用已连接模型提取主题与关系，会产生上游模型费用。请核对引用原文。'}</p>
          <Button className="mt-4 h-10 w-full" loading={busy} disabled={!selectedConversation || (mode === 'ai' && !status?.reachable)} onClick={() => void generate()}><Network size={15} />{busy ? '正在整理…' : '整理为图谱'}</Button>
          {mode === 'outline' && !status?.reachable && <p className="mt-2 text-[10px] leading-5 text-ink-400">直接在工作站组织原文，无需外部服务。</p>}
          <Button variant="ghost" className="mt-2 h-10 w-full" loading={exporting} disabled={!selectedConversation || busy} onClick={() => void exportSource()}><ArrowDownToLine size={14} />下载会话原文</Button>
          <Button variant="ghost" className="mt-1 h-10 w-full" loading={exportingProject} disabled={!selectedConversation || busy} onClick={() => void exportProject()}><ArrowDownToLine size={14} />导出图谱项目</Button>
          <p className="mt-1 text-center text-[10px] leading-5 text-ink-400">导出可离线使用，无需连接知识服务。</p>
        </div>
      </aside>
      <section className="material-card min-w-0 overflow-hidden p-3" aria-label="图谱结果">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 px-3 py-3">
          <div className="flex min-w-0 items-center gap-2 text-xs"><Network size={15} className="shrink-0 text-ink-400" /><span className="truncate font-medium text-ink-800">{graph?.title ?? '会话 → 结构 → 原文'}</span></div>
          {graph && <div className="flex flex-wrap items-center gap-1 text-xs"><button type="button" onClick={() => setView('canvas')} aria-pressed={view === 'canvas'} className={cn('rounded-md px-2.5 py-1.5', view === 'canvas' ? 'bg-cream-200 text-ink-900' : 'text-ink-400')}>画布</button><button type="button" onClick={() => setView('list')} aria-pressed={view === 'list'} className={cn('rounded-md px-2.5 py-1.5', view === 'list' ? 'bg-cream-200 text-ink-900' : 'text-ink-400')}>节点列表</button><Button size="sm" variant="ghost" onClick={() => download(graph, `chatgraph-${graph.id}.json`)}><ArrowDownToLine size={13} />下载图谱</Button></div>}
        </div>
        {!graph ? <div className="material-inset flex min-h-[480px] flex-col items-center justify-center rounded-2xl px-6 py-16 text-center"><div className="material-card tone-mint mb-6 flex h-20 w-20 items-center justify-center rounded-[24px] text-ink-600">{busy ? <Spinner size={24} /> : <Network size={32} strokeWidth={1.5} />}</div><h2 className="text-xl font-semibold tracking-tight text-ink-800">{busy ? '正在连接观点与原文' : '给对话一张知识地图'}</h2><p className="mt-3 max-w-sm text-sm leading-7 text-ink-400">{busy ? '结果返回后，可以逐个查看节点并核对来源。' : '选择一个 Agent 会话，整理关键内容。点击图谱节点，即可看到对应的完整发言。'}</p><div className="mt-8 flex flex-wrap justify-center gap-3 text-[11px] text-ink-500"><span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-2 shadow-sm"><MessageSquare size={13} />保留对话</span><span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-2 shadow-sm"><GitBranch size={13} />连接观点</span><span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-2 shadow-sm"><FileText size={13} />原文可查</span></div></div> : <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-cream-200 px-4 py-2 text-[11px] text-ink-400"><span>{graph.mode === 'outline' ? `${engine === 'workstation' ? '工作站原文画布' : 'ChatGraph 原文整理'} · 未调用模型` : `AI 结构化 · ${graph.analysis?.model || '已连接模型'}`}</span><span className="tabular-nums">{graph.nodes.length} 个节点 · {graph.edges.length} 条关系 · {graph.messages.length} 条原文</span><span>预览结果，请下载保存</span></div>
          <div className="grid min-w-0 overflow-hidden rounded-2xl xl:grid-cols-[minmax(0,1fr)_260px]">
            {view === 'canvas' ? <GraphCanvas graph={graph} selectedId={selectedNodeId} onSelect={setSelectedNodeId} /> : <div className="h-[480px] overflow-y-auto lg:h-[600px]">{graph.nodes.map((node) => <button key={node.id} type="button" onClick={() => setSelectedNodeId(node.id)} aria-pressed={node.id === selectedNodeId} className={cn('flex w-full gap-3 border-b border-cream-200 p-4 text-left', selectedNodeId === node.id ? 'bg-claude-50' : 'hover:bg-cream-50')}><GitBranch size={14} className="mt-1 shrink-0 text-ink-400" /><span className="min-w-0"><span className="block text-[10px] text-ink-400">{typeNames[node.type] ?? node.type} · {node.sourceIds.length} 条引用</span><span className="mt-1 block text-sm text-ink-800">{node.label}</span></span></button>)}</div>}
            <aside className="min-w-0 border-t border-cream-300 xl:h-[600px] xl:overflow-y-auto xl:border-l xl:border-t-0" aria-label="节点与原文">
              <div className="p-4"><div className="mb-3 flex items-center gap-2 text-xs font-medium text-ink-600"><FileText size={14} />节点详情与原文</div>{selectedNode && <><div className="mb-2 flex flex-wrap gap-2 text-[10px] text-ink-400"><span>{stanceNames[selectedNode.stance]}</span><span>{statusNames[selectedNode.status]}</span></div><h3 className="break-words text-sm font-semibold leading-6 text-ink-900">{selectedNode.label}</h3>{selectedNode.summary && <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-ink-500">{selectedNode.summary}</p>}<div className="mt-5 border-t border-cream-200 pt-4"><h4 className="mb-3 text-[11px] font-medium text-ink-600">引用原文 · {sources.length}</h4>{!sources.length && <p className="text-xs leading-5 text-ink-400">此节点没有关联原文；请勿将其视为已核实结论。</p>}{sources.map((source, index) => <article key={source.id} className="mb-4 rounded-lg bg-cream-50 p-3"><div className="mb-2 text-[10px] text-ink-400">{source.role === 'user' ? '你' : 'Agent'} · 引用 {index + 1}</div><p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-6 text-ink-700">{source.content}</p></article>)}</div></>}</div>
            </aside>
          </div>
        </>}
      </section>
    </div>
  </PageContainer>;
}
