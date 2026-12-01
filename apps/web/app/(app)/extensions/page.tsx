'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Boxes, Cable, ChevronDown, CircleAlert, ExternalLink, GitBranch, Monitor, RefreshCw, Search } from 'lucide-react';
import { gatewayApi, type WorkstationApp } from '@/lib/workstation-api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, Chip, Input, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';

const CATEGORIES = [
  { id: 'all', label: '全部组件' },
  { id: 'gateway', label: '模型网关' },
  { id: 'canvas', label: '画布与图谱' },
  { id: 'orchestration', label: '编排与工作流' },
  { id: 'desktop', label: '桌面工具' },
  { id: 'tools', label: '工具与连接' },
] as const;
const MODE_LABEL: Record<WorkstationApp['integrationMode'], string> = {
  api: 'API 连接',
  'desktop-companion': '桌面协作工具',
  'frontend-framework': '前端框架',
  'browser-tools': '浏览器工具',
  'licensed-external': '外部应用',
};
const MODE_DESCRIPTION: Record<WorkstationApp['integrationMode'], string> = {
  api: '先在自己的环境部署并启动服务，再在「模型与连接」配置地址和上游密钥。',
  'desktop-companion': '在桌面客户端中使用。若提供本地模型代理，可在启动代理后配置模型连接。',
  'frontend-framework': '作为画布或编排开发的源码组件使用；运行能力取决于对应适配与服务配置。',
  'browser-tools': '按项目说明配置浏览器端工具，通过支持的接口与工作站协作。',
  'licensed-external': '按项目许可证部署和使用，再通过其公开接口接入。',
};
const LINK_CLASS = 'inline-flex min-h-10 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-medium text-ink-700 shadow-sm transition-colors hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude';
const CATEGORY_SURFACES: Record<WorkstationApp['category'], string> = {
  gateway: 'tone-lavender', canvas: 'tone-butter', orchestration: 'tone-mint', desktop: 'tone-peach', tools: 'tone-mint',
};

export default function ExtensionsPage() {
  const [apps, setApps] = useState<WorkstationApp[]>([]);
  const [reviewedAt, setReviewedAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]['id']>('all');
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const seq = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const catalog = await gatewayApi.appCatalog();
      if (seq === sequence.current) {
        setApps(Array.isArray(catalog.apps) ? catalog.apps : []);
        setReviewedAt(catalog.reviewedAt || '');
      }
    } catch (cause) { if (seq === sequence.current) setError(friendlyError(cause)); }
    finally { if (seq === sequence.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(); return () => { sequence.current++; }; }, [load]);

  const needle = query.trim().toLowerCase();
  const filtered = apps.filter((app) => (category === 'all' || app.category === category) && [app.name, app.description, ...(app.capabilities ?? [])].join(' ').toLowerCase().includes(needle));

  return <PageContainer width="wide"><PageHeader eyebrow="OPEN SOURCE TOOLBOX" title="扩展与开源组件" subtitle="从仓库源码到可调用能力，查看每个组件的来源和接入方式。" actions={<Button variant="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />刷新清单</Button>} />
    <div className="material-card tone-lavender mb-8 flex flex-col gap-4 p-6 sm:flex-row sm:items-center"><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/85 text-ink-700 shadow-sm"><GitBranch size={22} aria-hidden /></span><div className="min-w-0 flex-1"><h2 className="text-base font-semibold tracking-tight text-ink-800">你的开源工具箱</h2><p className="mt-1.5 text-xs leading-6 text-ink-500">源码清单与运行状态分别记录。模型服务需配置并验证，桌面工具在各自客户端运行。</p></div><a href="https://github.com/Linxiushen" target="_blank" rel="noreferrer" className={LINK_CLASS}>查看 GitHub<ExternalLink size={12} aria-hidden /></a></div>
    <div className="mb-6 flex flex-col justify-between gap-4 xl:flex-row xl:items-center"><div className="flex flex-wrap gap-1.5" aria-label="组件分类">{CATEGORIES.map((item) => <button type="button" key={item.id} onClick={() => setCategory(item.id)} aria-pressed={category === item.id} className={`min-h-10 rounded-full px-4 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:shadow-ringClaude ${category === item.id ? 'bg-ink-900 text-white shadow-sm' : 'bg-cream-100 text-ink-600 hover:bg-cream-200'}`}>{item.label}</button>)}</div><div className="relative w-full xl:w-64"><Search size={14} className="pointer-events-none absolute left-3 top-3 text-ink-400" aria-hidden /><Input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索组件或能力" aria-label="搜索组件或能力" className="pl-9" /></div></div>
    {loading ? <Card><LoadingRow label="正在同步开源组件清单…" /></Card> : error ? <Card className="p-5" role="alert"><p className="flex items-center gap-2 text-sm font-medium text-ink-800"><CircleAlert size={16} aria-hidden />组件清单加载失败</p><p className="mt-2 break-words text-xs leading-5 text-ink-500">{error}</p><Button variant="secondary" size="sm" className="mt-3" onClick={() => void load()}>重新加载</Button></Card> : !filtered.length ? <Card className="px-5 py-12 text-center"><Boxes size={24} className="mx-auto mb-3 text-ink-400" aria-hidden /><p className="text-sm text-ink-700">{apps.length ? '没有找到匹配的组件' : '清单中暂时没有组件'}</p>{(query || category !== 'all') && <Button variant="ghost" size="sm" className="mt-3" onClick={() => { setQuery(''); setCategory('all'); }}>清除筛选</Button>}</Card> : <div className="grid gap-4 lg:grid-cols-2">{filtered.map((app) => <ExtensionCard app={app} key={app.id} />)}</div>}
    <div className="mt-6 flex flex-wrap justify-between gap-3 border-t border-cream-400 pt-4 text-[11px] text-ink-400"><span>清单审核日期：{reviewedAt || '尚未同步'}</span><Link href="/marketplace" className="inline-flex min-h-7 items-center gap-1 text-ink-600 hover:text-ink-900">浏览工作流与 Prompt 市场<ArrowRight size={12} aria-hidden /></Link></div>
  </PageContainer>;
}

function ExtensionCard({ app }: { app: WorkstationApp }) {
  const Icon = app.category === 'desktop' ? Monitor : app.category === 'gateway' ? Cable : Boxes;
  const integrationDescription = app.id === 'chatgraph'
    ? '由部署者连接 ChatGraph 服务后，在「知识画布」整理会话，生成并预览或下载知识图谱。'
    : MODE_DESCRIPTION[app.integrationMode];
  return (
    <Card className={`flex min-w-0 flex-col overflow-hidden ${CATEGORY_SURFACES[app.category]}`}>
      <div className="flex-1 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/85 text-ink-700 shadow-sm"><Icon size={21} aria-hidden /></span>
            <div className="min-w-0"><h2 className="break-words text-lg font-semibold tracking-tight text-ink-900">{app.name}</h2><p className="mt-1 text-[11px] text-ink-500">{MODE_LABEL[app.integrationMode]} · {app.license}</p></div>
          </div>
          <Chip>{app.runtimeStatus === 'external-client' ? '外部客户端' : '需配置服务'}</Chip>
        </div>
        <p className="mt-5 text-xs leading-6 text-ink-600">{app.description}</p>
        <div className="mt-3 flex flex-wrap gap-1.5">{(app.capabilities ?? []).map((capability) => <span key={capability} className="rounded-full bg-white/60 px-2.5 py-1 text-[10px] text-ink-500">{capability}</span>)}</div>
        <div className="mt-5 rounded-2xl bg-white/70 p-4 shadow-sm">
          <p className="text-xs font-medium text-ink-700">接入方式</p>
          <p className="mt-1 text-xs leading-5 text-ink-500">{integrationDescription}</p>
          {app.defaultPort && <p className="mt-2 font-mono text-[11px] text-ink-500">默认端口 :{app.defaultPort}</p>}
          {(app.protocols ?? []).length > 0 && <p className="mt-1 text-[11px] leading-5 text-ink-500">接口：{app.protocols.join(' · ')}</p>}
        </div>
        {(app.notes ?? []).length > 0 && (
          <details className="group mt-3">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded text-xs text-ink-600 focus-visible:outline-none focus-visible:shadow-ringClaude"><ChevronDown size={12} className="group-open:rotate-180" aria-hidden />使用与许可证说明</summary>
            <ul className="mt-2 space-y-1.5 pl-4 text-[11px] leading-5 text-ink-500">{app.notes.map((note) => <li key={note} className="list-disc">{note}</li>)}</ul>
          </details>
        )}
      </div>
      <div className="mx-3 mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-white/55 px-3 py-3">
        {app.category === 'gateway' && app.integrationMode === 'api' && <Link href="/connections" className={LINK_CLASS}>配置模型连接<ArrowRight size={12} aria-hidden /></Link>}
        {app.id === 'chatgraph' && <Link href="/knowledge-graph" className={LINK_CLASS}>打开知识画布<ArrowRight size={12} aria-hidden /></Link>}
        <a href={app.repoUrl} target="_blank" rel="noreferrer" className={LINK_CLASS}>项目源码<ExternalLink size={12} aria-hidden /></a>
        {app.upstreamUrl && app.upstreamUrl !== app.repoUrl && <a href={app.upstreamUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 text-xs text-ink-500 hover:text-ink-900">上游项目<ExternalLink size={11} aria-hidden /></a>}
        <span className="ml-auto text-[10px] text-ink-400" title={app.sourceRevision}>源码已核验{app.sourceRevision ? ` · ${app.sourceRevision.slice(0, 7)}` : ''}</span>
      </div>
    </Card>
  );
}
