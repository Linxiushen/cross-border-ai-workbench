'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { ArrowRight, Bot, Cable, Image as ImageIcon, Package, Plus, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { gatewayApi } from '@/lib/workstation-api';
import { projectsApi, type ProjectInput, type TaskTemplateKey, type WorkstationProject } from '@/lib/workstation-projects-api';
import { TEMPLATE_OPTIONS } from '@/lib/workstation-delivery';
import { Button, Card, EmptyState, LoadingRow, PageContainer, PageHeader, SectionTitle } from '@/components/ui/primitives';
import { DELIVERY_LINK, DeliveryError, ProductContext, ProjectEditor, TaskComposer, TaskRow, useDeliveryResource } from '@/components/workstation/delivery-ui';
import { InformationBrief } from '@/components/workstation/information-brief';
// Intent: the merchant picks a product and commissions a real deliverable. The
// product list leads; templates form one production rail, with connections reduced
// to supporting text. Existing cream/ink surfaces, 4px rhythm and 14px type stay.
export default function WorkstationPage() {
    const router = useRouter();
    const [editorOpen, setEditorOpen] = useState(false);
    const [selectedProject, setSelectedProject] = useState<WorkstationProject | null>(null);
    const [template, setTemplate] = useState<TaskTemplateKey>('product-suite');
    const load = useCallback((signal: AbortSignal) => Promise.all([projectsApi.listProjects(signal), projectsApi.listTasks(signal)]), []);
    const resource = useDeliveryResource(load);
    const loadConnections = useCallback(async (signal: AbortSignal) => {
        const [connections, mcp] = await Promise.all([gatewayApi.listConnections(signal), api.mcpServersList()]);
        return { ready: connections.filter((item) => item.enabled).reduce((count, item) => count + (item.modelCapabilities ?? []).filter((model) => model.toolCallingVerified).length, 0), tools: mcp.filter((item) => item.enabled && item.status === 'connected').reduce((count, item) => count + item.toolCount, 0) };
    }, []);
    const connections = useDeliveryResource(loadConnections);
    const [projects = [], tasks = []] = resource.data || [];
    const currentTasks = tasks.filter((task) => task.status !== 'completed' && task.status !== 'canceled').slice(0, 5);
    const createProject = async (body: ProjectInput) => {
        const project = await projectsApi.createProject(body);
        setEditorOpen(false);
        router.push(`/workstation/projects/${encodeURIComponent(project.id)}`);
    };
    const chooseTemplate = (key: TaskTemplateKey) => {
        setTemplate(key);
        if (projects.length === 1)
            setSelectedProject(projects[0]);
        else
            document.getElementById('project-library')?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    return <PageContainer width="wide">
    <InformationBrief/>
    <PageHeader eyebrow="PRODUCT WORKSPACE" title="从商品资料，到可交付的结果。" subtitle="为每个 SKU 留下上下文，让方案、Agent 和创作产物接着上一次的工作继续。" actions={<><Button variant="secondary" disabled={resource.loading} onClick={() => void resource.reload()} aria-label="刷新项目与任务"><RefreshCw size={14} className={resource.loading ? 'animate-spin' : ''} aria-hidden/>刷新</Button><Button onClick={() => setEditorOpen(true)}><Plus size={15} aria-hidden/>新建商品项目</Button></>}/>
    <section className="material-card tone-lavender mb-8 overflow-hidden p-5 sm:p-6" aria-labelledby="production-title"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="mb-2 text-[10px] font-medium tracking-[0.15em] text-ink-500">BRIEF → PLAN → MAKE → REVIEW</p><h2 id="production-title" className="text-xl font-semibold text-ink-900">今天，交付什么？</h2><p className="mt-2 text-xs leading-5 text-ink-600">选择一个流程，再将它交给对应的商品项目。</p></div><Link href="/chat" className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs font-medium text-ink-700 hover:bg-white/45"><Bot size={15} aria-hidden/>通用 Agent<ArrowRight size={13} aria-hidden/></Link></div><div className="mt-6 grid gap-2 sm:grid-cols-3">{TEMPLATE_OPTIONS.slice(0, 3).map((item, index) => <button type="button" key={item.key} onClick={() => chooseTemplate(item.key)} className={`group flex min-h-28 flex-col rounded-2xl border p-4 text-left transition-colors ${template === item.key ? 'border-ink-400/40 bg-white/70' : 'border-white/40 bg-white/35 hover:bg-white/65'}`} aria-pressed={template === item.key}><span className="flex w-full items-center justify-between text-[11px] tabular-nums text-ink-500">0{index + 1}<ArrowRight size={14} aria-hidden/></span><span className="mt-3 text-sm font-semibold text-ink-900">{item.title}</span><span className="mt-1 text-[11px] leading-5 text-ink-600">{item.description}</span></button>)}</div></section>
    <div className="grid min-w-0 gap-8 xl:grid-cols-[minmax(0,1.3fr)_minmax(280px,1fr)]"><section id="project-library" className="min-w-0 scroll-mt-5" aria-labelledby="projects-title"><SectionTitle title={<span id="projects-title">商品项目 <span className="ml-2 font-normal tabular-nums text-ink-400">{projects.length}</span></span>} hint={`已选“${TEMPLATE_OPTIONS.find((item) => item.key === template)?.title}”，从一个商品开始。`}/>
      <Card className="overflow-hidden">{resource.loading && !resource.data ? <LoadingRow label="正在同步商品项目…"/> : resource.error ? <DeliveryError message={resource.error} retry={() => void resource.reload()}/> : !projects.length ? <EmptyState icon="◻" title="建立第一个商品项目" hint="加入 SKU、原图与已确认卖点。每次创作都能使用一致的商品资料。" action={<Button onClick={() => setEditorOpen(true)}><Package size={14} aria-hidden/>录入商品资料</Button>}/> : <div className="space-y-2 p-3">{projects.map((project) => <article key={project.id} className="rounded-2xl border border-cream-200/70 p-3 sm:p-4"><Link href={`/workstation/projects/${encodeURIComponent(project.id)}`} className="block rounded-2xl focus-visible:shadow-ringClaude"><ProductContext project={project}/></Link><p className="mt-3 line-clamp-2 text-xs leading-5 text-ink-500">{project.facts || '补充商品规格和已确认卖点，帮助 Agent 使用有依据的资料。'}</p><div className="mt-3 flex flex-wrap justify-end gap-2"><Link href={`/workstation/projects/${encodeURIComponent(project.id)}`} className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-600 hover:bg-cream-100">查看项目<ArrowRight size={13} aria-hidden/></Link><Button size="sm" variant="secondary" className="min-h-11" onClick={() => setSelectedProject(project)}>创建任务<Plus size={13} aria-hidden/></Button></div></article>)}</div>}</Card>
    </section><aside className="min-w-0 space-y-7"><section aria-labelledby="current-tasks-title"><SectionTitle title={<span id="current-tasks-title">继续交付</span>} hint="任务会保存方案、会话和各版本产物。"/><Card className="overflow-hidden">{resource.loading && !resource.data ? <LoadingRow label="正在同步任务…"/> : resource.error ? <p className="p-5 text-xs text-ink-500">任务同步失败，请刷新重试。</p> : currentTasks.length ? <div className="p-2">{currentTasks.map((task) => <TaskRow key={task.id} task={task}/>)}</div> : <EmptyState icon="↗" title="当前没有待交付任务" hint="选择一个商品项目，开始套图、Listing 或日报任务。"/>}</Card></section><section className="material-inset rounded-2xl p-5" aria-labelledby="tools-title"><h2 id="tools-title" className="text-sm font-semibold text-ink-800">工具准备</h2><p className="mt-2 text-xs leading-5 text-ink-500">{connections.loading ? '正在检查连接…' : connections.error ? '连接状态暂不可用，请到设置中检查。' : `${connections.data?.ready ?? 0} 个通过工具验证的模型 · ${connections.data?.tools ?? 0} 个已连接 MCP 工具`}</p><div className="mt-4 flex flex-wrap gap-2"><Link href="/connections" className={DELIVERY_LINK}><Cable size={14} aria-hidden/>模型连接</Link><Link href="/studio" className={DELIVERY_LINK}><ImageIcon size={14} aria-hidden/>GenScape</Link></div><Link href="/settings/mcp-client" className="mt-3 inline-flex min-h-11 items-center gap-2 text-xs text-ink-500 hover:text-ink-900">管理 MCP 工具<ArrowRight size={13} aria-hidden/></Link></section></aside></div>
    <ProjectEditor open={editorOpen} onClose={() => setEditorOpen(false)} onSubmit={createProject}/>
    {selectedProject && <TaskComposer open project={selectedProject} initialTemplate={template} onClose={() => setSelectedProject(null)} onSubmit={async (body) => { const task = await projectsApi.createTask(selectedProject.id, body); router.push(`/workstation/tasks/${encodeURIComponent(task.id)}`); }}/>}
  </PageContainer>;
}
