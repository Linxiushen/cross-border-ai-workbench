'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { ArrowLeft, FileImage, Pencil, Plus, RefreshCw } from 'lucide-react';
import { projectsApi, type TaskTemplateKey } from '@/lib/workstation-projects-api';
import { TEMPLATE_OPTIONS } from '@/lib/workstation-delivery';
import { Button, Card, EmptyState, PageContainer, PageHeader, SectionTitle } from '@/components/ui/primitives';
import { DELIVERY_LINK, DeliveryError, InitialDeliveryLoading, ProductContext, ProjectEditor, TaskComposer, TaskRow, useDeliveryResource } from '@/components/workstation/delivery-ui';
// One product brief serves every task. Its facts remain readable beside a task
// ledger, using the existing surface hierarchy instead of metric-card grids.
export default function ProjectDetailPage() {
    const params = useParams<{
        id: string;
    }>();
    const router = useRouter();
    const id = params.id;
    const loader = useCallback((signal: AbortSignal) => projectsApi.getProject(id, signal), [id]);
    const resource = useDeliveryResource(loader);
    const [editing, setEditing] = useState(false);
    const [template, setTemplate] = useState<TaskTemplateKey | null>(null);
    const project = resource.data;
    return <PageContainer width="wide"><Link href="/workstation" className="mb-4 inline-flex min-h-11 items-center gap-2 text-xs text-ink-500 hover:text-ink-900"><ArrowLeft size={14} aria-hidden/>商品工作站</Link>{!project ? resource.error ? <DeliveryError message={resource.error} retry={() => void resource.reload()}/> : <InitialDeliveryLoading label="正在读取商品项目…"/> : <>
    <PageHeader eyebrow="PRODUCT PROJECT" title={project.name} subtitle="将商品事实、原始素材与交付任务留在同一个上下文里。" actions={<><Button variant="secondary" disabled={resource.loading} onClick={() => void resource.reload()}><RefreshCw size={14} className={resource.loading ? 'animate-spin' : ''} aria-hidden/>刷新</Button><Button variant="secondary" onClick={() => setEditing(true)}><Pencil size={14} aria-hidden/>编辑资料</Button><Button onClick={() => setTemplate('product-suite')}><Plus size={14} aria-hidden/>新建任务</Button></>}/>
    <ProductContext project={project}/>{resource.error && <div className="mt-4"><DeliveryError message={resource.error} retry={() => void resource.reload()}/></div>}
    <div className="mt-8 grid min-w-0 gap-8 lg:grid-cols-[minmax(260px,.8fr)_minmax(0,1.4fr)]"><aside className="min-w-0 space-y-6"><section><SectionTitle title="商品事实与资料" hint="作为后续任务输入，执行时保存资料快照。"/><Card className="p-5"><p className="whitespace-pre-wrap break-words text-sm leading-7 text-ink-700">{project.facts || '暂无资料。添加尺寸、材质、已确认卖点和待补信息，让 Agent 有据可依。'}</p>{!project.facts && <Button variant="secondary" className="mt-4" onClick={() => setEditing(true)}>补充商品资料</Button>}</Card></section><section className="material-inset rounded-2xl p-5"><h2 className="flex items-center gap-2 text-sm font-semibold text-ink-800"><FileImage size={15} aria-hidden/>原始素材 <span className="font-normal tabular-nums text-ink-400">{project.sourceAssetIds.length}</span></h2><p className="mt-2 text-xs leading-5 text-ink-500">原图、说明书与业务报表跟随项目引用，任务只使用当前账号可访问的素材。</p>{project.sourceAssetIds.length ? <ul className="mt-3 space-y-2">{project.sourceAssetIds.map((source) => <li key={source} className="truncate font-mono text-[11px] text-ink-500" title={source}>{source}</li>)}</ul> : <p className="mt-3 text-xs text-ink-400">还没有关联素材</p>}<Button variant="secondary" size="sm" className="mt-4" onClick={() => setEditing(true)}>管理素材</Button></section></aside><section className="min-w-0" aria-labelledby="task-ledger-title"><SectionTitle title={<span id="task-ledger-title">交付任务</span>} hint={`${project.tasks.length} 个任务 · 每个任务独立保留方案、对话和产物版本`}/><div className="mb-4 flex flex-wrap gap-2">{TEMPLATE_OPTIONS.map((item) => <button type="button" key={item.key} className={DELIVERY_LINK} onClick={() => setTemplate(item.key)}>{item.title}<Plus size={12} aria-hidden/></button>)}</div><Card>{project.tasks.length ? <div className="p-2">{project.tasks.map((task) => <TaskRow key={task.id} task={task}/>)}</div> : <EmptyState icon="↗" title="资料就位，开始一次交付" hint="先用少量真实输入完成一个任务，再复用成功的流程。" action={<Button onClick={() => setTemplate('product-suite')}>创建第一个任务</Button>}/>}</Card></section></div>
    <ProjectEditor open={editing} project={project} onClose={() => setEditing(false)} onSubmit={async (body, expectedVersion) => { await projectsApi.updateProject(id, { ...body, expectedVersion: expectedVersion ?? project.version }); setEditing(false); await resource.reload(); }}/>
    {template && <TaskComposer open project={project} initialTemplate={template} onClose={() => setTemplate(null)} onSubmit={async (body) => { const task = await projectsApi.createTask(id, body); router.push(`/workstation/tasks/${encodeURIComponent(task.id)}`); }}/>}
  </>}</PageContainer>;
}
