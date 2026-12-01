'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, CircleAlert, FileText, Package, Upload, X } from 'lucide-react';
import { uploadFile } from '@/lib/api';
import { friendlyError } from '@/lib/error-message';
import { TASK_STATUS_LABELS, TEMPLATE_OPTIONS } from '@/lib/workstation-delivery';
import { projectsApi, type ProjectInput, type TaskInput, type TaskStatus, type TaskTemplateKey, type WorkstationProject, type WorkstationTask } from '@/lib/workstation-projects-api';
import { Button, Chip, Field, Input, LoadingRow } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { createDeliveryRefresh, type DeliveryResourceState } from './delivery-refresh';
import { useUnsavedDelivery } from './use-unsaved-delivery';
export const DELIVERY_LINK = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-cream-300 bg-white px-4 text-xs font-medium text-ink-700 shadow-soft hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude';
export const DELIVERY_TEXTAREA = 'material-inset w-full resize-y rounded-2xl border border-cream-300/70 bg-cream-100 p-3.5 text-sm leading-6 text-ink-900 placeholder:text-ink-400 focus:outline-none focus:shadow-ringClaude disabled:opacity-60';
export function useDeliveryResource<T>(loader: (signal: AbortSignal) => Promise<T>, options: {
    pollWhen?: (data: T) => boolean;
    refreshOnFocus?: boolean;
    retryWhileUnknown?: () => boolean;
    suspendWhenHidden?: boolean;
} = {}) {
    const { pollWhen, refreshOnFocus = false, retryWhileUnknown, suspendWhenHidden = false } = options;
    const [state, setState] = useState<DeliveryResourceState<T>>({ data: null, error: null, loading: true, lastLoadedAt: null, failures: 0, paused: false });
    const controllerRef = useRef<ReturnType<typeof createDeliveryRefresh<T>> | null>(null);
    const reload = useCallback(() => controllerRef.current?.refresh(true) ?? Promise.resolve(null), []);
    const discoverOnce = useCallback(() => controllerRef.current?.discoverOnce() ?? Promise.resolve(null), []);
    useEffect(() => {
        const watchVisibility = !!pollWhen || refreshOnFocus || suspendWhenHidden;
        const visible = !watchVisibility || document.visibilityState !== 'hidden';
        setState({ data: null, error: null, loading: visible, lastLoadedAt: null, failures: 0, paused: !visible });
        const controller = createDeliveryRefresh<T>({ load: loader, publish: (patch) => setState((current) => ({ ...current, ...patch })), formatError: (failure) => (failure as { status?: number })?.status === 401 ? '登录已失效，请重新登录后再同步' : friendlyError(failure), pollWhen, retryWhileUnknown, visible, refreshOnResume: !!pollWhen || refreshOnFocus || !suspendWhenHidden });
        controllerRef.current = controller;
        if (visible) void controller.refresh(false);
        const onVisibility = () => controller.setVisible(document.visibilityState !== 'hidden');
        const onFocus = () => { if (document.visibilityState !== 'hidden') void controller.refresh(false); };
        if (watchVisibility) document.addEventListener('visibilitychange', onVisibility);
        if (refreshOnFocus) window.addEventListener('focus', onFocus);
        return () => {
            controller.dispose();
            if (controllerRef.current === controller) controllerRef.current = null;
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('focus', onFocus);
        };
    }, [loader, pollWhen, refreshOnFocus, retryWhileUnknown, suspendWhenHidden]);
    return { ...state, reload, discoverOnce };
}
// Intent: a merchant verifies one SKU before commissioning work. The context rail
// remains compact and persistent; material surfaces and the existing ink/cream
// typography preserve the workstation's density (4px spacing, 14px body).
export function ProductContext({ project, linked = false }: {
    project: WorkstationProject;
    linked?: boolean;
}) {
    const title = <span className="truncate text-sm font-semibold text-ink-900">{project.name}</span>;
    return <div className="material-inset flex min-w-0 flex-col items-stretch gap-x-5 gap-y-3 rounded-2xl px-4 py-4 sm:flex-row sm:flex-wrap sm:items-center" aria-label="当前商品项目">
    <div className="flex min-w-0 items-center gap-3 sm:flex-1 sm:basis-56"><Package size={18} className="shrink-0 text-ink-500" aria-hidden/><div className="min-w-0">{linked ? <Link href={`/workstation/projects/${encodeURIComponent(project.id)}`} className="block truncate hover:underline">{title}</Link> : title}<div className="mt-1 break-words font-mono text-[11px] text-ink-500">SKU {project.sku || '待补充'}{project.brand ? ` · ${project.brand}` : ''}</div></div></div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-500"><span>{project.marketplace || '市场待补充'}</span><span>{project.language || '语言待补充'}</span><span className="tabular-nums">{project.sourceAssetIds.length} 份原始素材</span><span className="tabular-nums">资料 v{project.version}</span></div>
  </div>;
}
export function TaskStatusChip({ status }: {
    status: TaskStatus;
}) {
    const tone = status === 'completed' ? 'success' : status === 'failed' ? 'danger' : status === 'review' || status === 'draft' ? 'warn' : 'neutral';
    return <Chip tone={tone}>{TASK_STATUS_LABELS[status]}</Chip>;
}
export function DeliveryError({ message, retry }: {
    message: string;
    retry?: () => void;
}) {
    return <div className="rounded-2xl bg-cream-100 p-5" role="alert"><p className="flex items-center gap-2 text-sm font-medium text-ink-800"><CircleAlert size={16} aria-hidden/>暂时无法完成操作</p><p className="mt-2 break-words text-xs leading-5 text-ink-600">{message}</p>{retry && <Button variant="secondary" size="sm" onClick={retry} className="mt-3">重新加载</Button>}</div>;
}
export function DeliveryConflict({ latest, onLoad, actionLabel = '载入最新内容' }: { latest: string; onLoad: () => void; actionLabel?: string }) {
    return <section className="material-inset rounded-2xl p-4" aria-label="版本冲突处理"><p className="text-xs leading-6 text-ink-600">其他窗口更新了资料。你的输入仍保留在上方，核对最新内容后再决定是否重新载入。</p><details className="mt-2"><summary className="min-h-11 cursor-pointer py-3 text-xs font-medium text-ink-700">查看最新内容</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-xs leading-6 text-ink-600">{latest.slice(0, 24000)}{latest.length > 24000 ? '\n（预览已截断）' : ''}</pre></details><Button type="button" size="sm" variant="secondary" onClick={onLoad}>{actionLabel}</Button></section>;
}
export function TaskRow({ task }: {
    task: WorkstationTask;
}) {
    return <Link href={`/workstation/tasks/${encodeURIComponent(task.id)}`} className="group flex min-h-24 min-w-0 items-center gap-3 rounded-2xl px-4 py-4 hover:bg-cream-100 focus-visible:shadow-ringClaude"><FileText size={18} className="shrink-0 text-ink-400" aria-hidden/><div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium text-ink-900">{task.title}</h3><p className="mt-1 truncate text-xs text-ink-500">{task.goal}</p></div><TaskStatusChip status={task.status}/><ArrowRight size={15} className="hidden shrink-0 text-ink-300 group-hover:text-ink-600 sm:block" aria-hidden/></Link>;
}
export function ProjectEditor({ open, project, onClose, onSubmit }: {
    open: boolean;
    project?: WorkstationProject;
    onClose: () => void;
    onSubmit: (value: ProjectInput, expectedVersion?: number) => Promise<void>;
}) {
    const [form, setForm] = useState<ProjectInput>({ name: '', sku: '', brand: '', marketplace: '', language: '中文', facts: '', sourceAssetIds: [] });
    const [files, setFiles] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [conflict, setConflict] = useState<WorkstationProject | null>(null);
    const uploadRef = useRef<HTMLInputElement>(null);
    const baseline = useRef(JSON.stringify(form));
    const editingVersion = useRef<number | undefined>(undefined);
    const dirty = open && JSON.stringify(form) !== baseline.current;
    const requestClose = useUnsavedDelivery(dirty, saving || uploading);
    useEffect(() => {
        if (!open)
            return;
        const initial = project ? { name: project.name, sku: project.sku, brand: project.brand, marketplace: project.marketplace, language: project.language, facts: project.facts, sourceAssetIds: [...project.sourceAssetIds] } : { name: '', sku: '', brand: '', marketplace: '', language: '中文', facts: '', sourceAssetIds: [] };
        baseline.current = JSON.stringify(initial);
        editingVersion.current = project?.version;
        setForm(initial);
        setError(null);
        setConflict(null);
        setFiles({});
    // A background refresh must not reset an editor already open for this SKU.
    }, [open, project?.id]);
    const set = (key: keyof ProjectInput, value: string) => setForm((current) => ({ ...current, [key]: value }));
    const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file)
            return;
        setUploading(true);
        setError(null);
        try {
            const asset = await uploadFile(file);
            setForm((current) => ({ ...current, sourceAssetIds: [...new Set([...current.sourceAssetIds, asset.assetId])] }));
            setFiles((current) => ({ ...current, [asset.assetId]: file.name }));
        }
        catch (failure) {
            setError(friendlyError(failure));
        }
        finally {
            setUploading(false);
        }
    };
    return <ResponsiveModal open={open} onClose={() => void requestClose(onClose)} title={project ? '编辑商品项目' : '新建商品项目'} maxWidthClass="max-w-2xl"><form onSubmit={async (event) => { event.preventDefault(); if (saving || uploading)
        return; setSaving(true); setError(null); try {
        await onSubmit({ ...form, name: form.name.trim() }, editingVersion.current);
        baseline.current = JSON.stringify(form);
    }
    catch (failure) {
        setError(friendlyError(failure));
        if (project && (failure as { status?: number })?.status === 409) {
            try { setConflict(await projectsApi.getProject(project.id)); } catch { /* The local draft remains editable if the read also fails. */ }
        }
    }
    finally {
        setSaving(false);
    } }}>
    <ModalBody className="space-y-5"><p className="text-xs leading-5 text-ink-500">原图、已确认规格和卖点只需录入一次，后续方案与产物持续引用同一个商品项目。</p><fieldset disabled={saving || uploading} className="min-w-0 space-y-4"><Field label="项目名称"><Input required maxLength={160} value={form.name} onChange={(event) => set('name', event.target.value)} placeholder="例如：轻量旅行背包 · 美国站"/></Field><div className="grid gap-4 sm:grid-cols-2"><Field label="商品 SKU"><Input maxLength={80} value={form.sku || ''} onChange={(event) => set('sku', event.target.value)} placeholder="SKU-001"/></Field><Field label="品牌"><Input maxLength={80} value={form.brand || ''} onChange={(event) => set('brand', event.target.value)} placeholder="品牌名称"/></Field><Field label="平台 / 市场"><Input maxLength={80} value={form.marketplace || ''} onChange={(event) => set('marketplace', event.target.value)} placeholder="例如：Amazon US"/></Field><Field label="交付语言"><Input maxLength={80} value={form.language || ''} onChange={(event) => set('language', event.target.value)} placeholder="例如：English (US)"/></Field></div><Field label="已确认的商品资料" hint="填写有来源的尺寸、材质、卖点与限制。未知内容请写“待确认”，不要使用未经核实的功效或认证。"><textarea rows={6} maxLength={24000} className={DELIVERY_TEXTAREA} value={form.facts} onChange={(event) => set('facts', event.target.value)} placeholder="尺寸：…&#10;材质：…&#10;卖点与证据：…&#10;待补资料：…"/></Field></fieldset><section aria-label="原始素材"><div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xs font-medium text-ink-600">商品原图与报表</span><Button type="button" size="sm" variant="secondary" loading={uploading} disabled={saving || uploading || form.sourceAssetIds.length >= 20} onClick={() => uploadRef.current?.click()}><Upload size={14} aria-hidden/>上传素材</Button></div><input ref={uploadRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label="上传商品素材" onChange={(event) => void upload(event)}/><p className="mt-2 text-[11px] leading-5 text-ink-400">上传到当前账号的素材库，最多关联 20 份；移除关联会保留原文件。</p><ul className="mt-2 space-y-1">{form.sourceAssetIds.map((id) => <li key={id} className="material-inset flex min-w-0 items-center gap-2 rounded-xl pl-3 text-xs text-ink-600"><span className="min-w-0 flex-1 truncate">{files[id] || `已关联素材 · ${id.slice(0, 8)}`}</span><button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl hover:bg-cream-200" disabled={saving || uploading} aria-label={`移除素材关联 ${files[id] || id}`} onClick={() => setForm((current) => ({ ...current, sourceAssetIds: current.sourceAssetIds.filter((sourceId) => sourceId !== id) }))}><X size={14} aria-hidden/></button></li>)}</ul></section>{error && <DeliveryError message={error}/>}{conflict && <DeliveryConflict latest={JSON.stringify({ name: conflict.name, sku: conflict.sku, brand: conflict.brand, marketplace: conflict.marketplace, language: conflict.language, facts: conflict.facts, sourceAssetIds: conflict.sourceAssetIds, version: conflict.version }, null, 2)} onLoad={() => void requestClose(() => { const latest: ProjectInput = { name: conflict.name, sku: conflict.sku, brand: conflict.brand, marketplace: conflict.marketplace, language: conflict.language, facts: conflict.facts, sourceAssetIds: [...conflict.sourceAssetIds] }; baseline.current = JSON.stringify(latest); editingVersion.current = conflict.version; setForm(latest); setFiles({}); setConflict(null); setError(null); })}/>}</ModalBody><ModalFooter><Button type="button" variant="ghost" disabled={saving || uploading} onClick={() => void requestClose(onClose)}>取消</Button><span className="mr-auto text-[11px] text-ink-500" role="status">{dirty ? '有未保存的修改' : ''}</span><Button type="submit" loading={saving} disabled={uploading || !form.name.trim()}>保存项目</Button></ModalFooter></form></ResponsiveModal>;
}
// The task brief owns attention. Template choices are compact radio rows; model
// setup stays out of this first decision, and the SKU context remains visible.
export function TaskComposer({ open, project, initialTemplate = 'product-suite', onClose, onSubmit }: {
    open: boolean;
    project: WorkstationProject;
    initialTemplate?: TaskTemplateKey;
    onClose: () => void;
    onSubmit: (value: TaskInput) => Promise<void>;
}) {
    const [form, setForm] = useState<TaskInput>({ title: '', goal: '', templateKey: initialTemplate, mode: 'plan' });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const drafts = useRef<Partial<Record<TaskTemplateKey, TaskInput>>>({});
    const baseline = useRef(JSON.stringify(form));
    const createBrief = (key: TaskTemplateKey): TaskInput => {
        const template = TEMPLATE_OPTIONS.find((item) => item.key === key)!;
        return { title: key === 'custom' ? '' : `${project.name.slice(0, 140)} · ${template.title}`, goal: template.goal, templateKey: key, mode: 'plan' };
    };
    const dirty = open && (JSON.stringify(form) !== baseline.current || Object.values(drafts.current).some((draft) => JSON.stringify(draft) !== JSON.stringify(createBrief(draft.templateKey))));
    const requestClose = useUnsavedDelivery(dirty, saving);
    useEffect(() => {
        if (!open)
            return;
        const initial = createBrief(initialTemplate);
        baseline.current = JSON.stringify(initial);
        drafts.current = {};
        setForm(initial);
        setError(null);
    }, [open, project.id, initialTemplate]);
    const chooseTemplate = (key: TaskTemplateKey) => {
        drafts.current[form.templateKey] = { ...form };
        setForm(drafts.current[key] || createBrief(key));
        setError(null);
    };
    return <ResponsiveModal open={open} onClose={() => void requestClose(onClose)} title="定义交付任务" maxWidthClass="max-w-2xl"><form onSubmit={async (event) => { event.preventDefault(); if (saving)
        return; setSaving(true); setError(null); try {
        await onSubmit({ ...form, title: form.title.trim(), goal: form.goal.trim() });
    }
    catch (failure) {
        setError(friendlyError(failure));
    }
    finally {
        setSaving(false);
    } }}><ModalBody className="space-y-5"><ProductContext project={project}/><fieldset disabled={saving} className="min-w-0 space-y-4"><fieldset><legend className="mb-2 text-xs font-medium text-ink-600">业务模板</legend><p className="mb-3 text-[11px] leading-5 text-ink-500">本次打开期间，切换模板会保留各自的编辑内容。</p><div className="grid gap-2 sm:grid-cols-2">{TEMPLATE_OPTIONS.map((template) => <label key={template.key} className={`flex min-h-16 cursor-pointer items-center gap-3 rounded-2xl border p-3 ${form.templateKey === template.key ? 'border-claude-300 bg-claude-50' : 'border-cream-300 bg-cream-100'}`}><input type="radio" name="task-template" value={template.key} checked={form.templateKey === template.key} onChange={() => chooseTemplate(template.key)}/><span className="text-xs font-medium text-ink-800">{template.title}</span></label>)}</div></fieldset><Field label="任务名称"><Input required maxLength={160} value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}/></Field><Field label="交付目标" hint="说明需要的产物、数量、使用场景与验收要求。"><textarea required rows={5} maxLength={12000} value={form.goal} className={DELIVERY_TEXTAREA} onChange={(event) => setForm((current) => ({ ...current, goal: event.target.value }))}/></Field><fieldset><legend className="mb-2 text-xs font-medium text-ink-600">工作方式</legend><div className="space-y-2">{[{ value: 'plan', title: '先规划', hint: '先核对并修改模板方案，确认后才进入执行。' }, { value: 'execute', title: '直接执行', hint: '任务准备就绪后，进入 Agent 对话选择模型并启动。' }].map((mode) => <label key={mode.value} className="material-inset flex cursor-pointer items-start gap-3 rounded-2xl p-4"><input className="mt-1" type="radio" name="task-mode" value={mode.value} checked={form.mode === mode.value} onChange={() => setForm((current) => ({ ...current, mode: mode.value as TaskInput['mode'] }))}/><span><span className="block text-sm font-medium text-ink-800">{mode.title}</span><span className="mt-1 block text-xs leading-5 text-ink-500">{mode.hint}</span></span></label>)}</div></fieldset></fieldset>{error && <DeliveryError message={error}/>}</ModalBody><ModalFooter><Button type="button" variant="ghost" disabled={saving} onClick={() => void requestClose(onClose)}>取消</Button><Button type="submit" loading={saving} disabled={!form.title.trim() || !form.goal.trim()}>创建任务<ArrowRight size={14} aria-hidden/></Button></ModalFooter></form></ResponsiveModal>;
}
export function InitialDeliveryLoading({ label }: {
    label: string;
}) { return <div className="material-card"><LoadingRow label={label}/></div>; }
