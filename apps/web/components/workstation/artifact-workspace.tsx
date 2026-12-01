'use client';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Code, Download, FilePlus2, FileText, History, Pencil, RotateCcw } from 'lucide-react';
import { projectsApi, type ArtifactInput, type ArtifactKind, type TaskDetail, type WorkstationArtifact } from '@/lib/workstation-projects-api';
import { artifactEditorText, canReviewArtifact, deliveryFilename, latestArtifacts, parseArtifactContent, REVIEW_LABELS } from '@/lib/workstation-delivery';
import { friendlyError } from '@/lib/error-message';
import { toast } from '@/components/ui/toast';
import { Button, Card, Chip, EmptyState, Field, Input, LoadingRow } from '@/components/ui/primitives';
import { ResponsiveModal, ModalBody, ModalFooter } from '@/components/ui/responsive-modal';
import { DELIVERY_LINK, DELIVERY_TEXTAREA, DeliveryConflict, DeliveryError, useDeliveryResource } from './delivery-ui';
import { useUnsavedDelivery } from './use-unsaved-delivery';
const SOURCE_LABELS: Record<string, string> = { manual: '人工录入', agent: 'Agent 产出', canvas: '画布保存', image_job: '图片生成任务', miaoda: '妙搭应用返回' };
const MarkdownArtifactPreview = dynamic(() => import('./markdown-artifact-preview'), {
    ssr: false,
    loading: () => <LoadingRow label="正在加载文档预览…" />,
});
// Intent: approve exactly the version being inspected. The deliverable is the
// focal surface; version/source/review metadata is secondary (11px ink-500).
// Existing 20px material cards and inset 4px spacing keep both themes coherent.
export function ArtifactWorkspace({ task, reload }: {
    task: TaskDetail;
    reload: () => Promise<unknown>;
}) {
    const latest = useMemo(() => latestArtifacts(task.artifacts), [task.artifacts]);
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [versionId, setVersionId] = useState<string | null>(null);
    const [view, setView] = useState<'preview' | 'source'>('preview');
    const [editor, setEditor] = useState<WorkstationArtifact | 'new' | null>(null);
    const [reviewDrafts, setReviewDrafts] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const reviewRef = useRef<HTMLTextAreaElement>(null);
    const selectedLatest = latest.find((item) => item.artifactKey === selectedKey) || latest[0];
    const versions = task.artifacts.filter((item) => item.artifactKey === selectedLatest?.artifactKey).sort((a, b) => b.version - a.version);
    const selected = versions.find((item) => item.id === versionId) || selectedLatest;
    const reviewNote = selected ? reviewDrafts[selected.id] || '' : '';
    const isLatest = selected?.id === selectedLatest?.id;
    const mutable = task.status !== 'running';
    const reviewable = !!selected && !!selectedLatest && canReviewArtifact(task.status, selected, selectedLatest);
    useEffect(() => { setError(null); }, [selected?.id]);
    const review = async (decision: 'approved' | 'changes_requested') => {
        if (!selected || busy || !reviewable)
            return;
        if (decision === 'changes_requested' && !reviewNote.trim()) {
            setError('请写下需要修改的内容，便于下一版继续。');
            reviewRef.current?.focus();
            return;
        }
        setBusy(decision);
        setError(null);
        try {
            await projectsApi.reviewArtifact(task.id, selected.id, { expectedVersion: task.version, decision, ...(reviewNote.trim() ? { note: reviewNote.trim() } : {}) });
            setReviewDrafts((current) => ({ ...current, [selected.id]: '' }));
            toast.success(decision === 'approved' ? '这一版已通过审核' : '修改意见已提交');
            await reload();
        }
        catch (failure) {
            setError(friendlyError(failure));
        }
        finally {
            setBusy(null);
        }
    };
    const download = async (format: 'markdown' | 'json') => {
        if (busy)
            return;
        setBusy(format);
        setError(null);
        try {
            const text = await projectsApi.exportTask(task.id, format);
            const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = deliveryFilename(task.title, format === 'json' ? 'json' : 'md');
            document.body.appendChild(link);
            try {
                link.click();
                toast.info(`已生成 ${format === 'json' ? 'JSON' : 'Markdown'} 文件并向浏览器请求下载，请在下载列表确认。`);
            }
            finally {
                link.remove();
                // Embedded browsers may dispatch downloads asynchronously after the click.
                window.setTimeout(() => URL.revokeObjectURL(url), 30000);
            }
        }
        catch (failure) {
            setError(friendlyError(failure));
        }
        finally {
            setBusy(null);
        }
    };
    return <section className="min-w-0" aria-labelledby="artifacts-title"><div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><h2 id="artifacts-title" className="text-base font-semibold text-ink-900">交付产物 <span className="ml-1 text-xs font-normal tabular-nums text-ink-400">{latest.length}</span></h2><p className="mt-1 text-xs text-ink-500">预览、修订与审核；通过审核才算验收完成。</p></div><Button size="sm" variant="secondary" className="min-h-11" disabled={!mutable || !!busy} onClick={() => setEditor('new')}><FilePlus2 size={14} aria-hidden/>补充产物</Button></div>
    <Card className="overflow-hidden">{!latest.length ? <EmptyState icon="▤" title="交付物会出现在这里" hint="执行 Agent 任务后保存结果，或手动添加 Markdown / JSON 产物。所有版本都保留来源与审核记录。" action={<Link href={`/studio/native?taskId=${encodeURIComponent(task.id)}`} className={DELIVERY_LINK}>关联创作画布</Link>}/> : <>
      <div className="flex flex-wrap gap-2 border-b border-cream-200 p-3" aria-label="选择产物">{latest.map((item) => <button type="button" key={item.artifactKey} aria-pressed={selectedLatest?.artifactKey === item.artifactKey} onClick={() => { setSelectedKey(item.artifactKey); setVersionId(null); }} className={`flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl px-3 text-xs ${selectedLatest?.artifactKey === item.artifactKey ? 'bg-ink-900 text-white' : 'bg-cream-100 text-ink-600 hover:bg-cream-200'}`}><FileText size={13} className="shrink-0" aria-hidden/><span className="truncate">{item.title}</span><span className="shrink-0 font-mono opacity-60">v{item.version}</span></button>)}</div>
      {selected && <><div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3"><div className="min-w-0"><h3 className="break-words text-lg font-semibold text-ink-900">{selected.title}</h3><p className="mt-2 text-[11px] leading-5 text-ink-400">{selected.kind.toUpperCase()} · {SOURCE_LABELS[selected.sourceType] || '其他来源'} · 版本 {selected.version}{selected.sourceMessageId ? ' · 已关联源消息' : ''}</p></div><Chip tone={selected.reviewStatus === 'approved' ? 'success' : selected.reviewStatus === 'changes_requested' ? 'warn' : 'neutral'}>{REVIEW_LABELS[selected.reviewStatus]}</Chip></div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-cream-200 px-5 pb-3"><div className="flex gap-1" aria-label="产物查看方式"><button type="button" className={`${DELIVERY_LINK} !min-h-10 !px-3 ${view === 'preview' ? '!bg-cream-200' : ''}`} aria-pressed={view === 'preview'} onClick={() => setView('preview')}><FileText size={13} aria-hidden/>预览</button><button type="button" className={`${DELIVERY_LINK} !min-h-10 !px-3 ${view === 'source' ? '!bg-cream-200' : ''}`} aria-pressed={view === 'source'} onClick={() => setView('source')}><Code size={13} aria-hidden/>原始内容</button></div>{selected.kind === 'canvas' ? <Link href={`/studio/native?taskId=${encodeURIComponent(task.id)}&artifactId=${encodeURIComponent(selected.id)}`} className={DELIVERY_LINK}>在画布中打开</Link> : (selected.kind === 'markdown' || selected.kind === 'json') && <Button size="sm" variant="ghost" className="min-h-11" disabled={!isLatest || !mutable || !!busy} onClick={() => setEditor(selected)}><Pencil size={13} aria-hidden/>创建修订版</Button>}</div>
        <div className="min-h-64 min-w-0 overflow-hidden px-5 py-5">{view === 'source' ? <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-cream-100 p-4 font-mono text-xs leading-6 text-ink-700">{artifactEditorText(selected.content)}</pre> : <ArtifactPreview artifact={selected}/>}</div>
        <details className="border-t border-cream-200 px-5 py-3"><summary className="flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-ink-600"><History size={14} aria-hidden/>版本记录 · {versions.length} 个版本</summary><div className="mb-2 space-y-1">{versions.map((version) => <button type="button" key={version.id} aria-pressed={selected.id === version.id} className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-2 rounded-xl px-3 text-left text-xs ${selected.id === version.id ? 'bg-cream-200' : 'hover:bg-cream-100'}`} onClick={() => setVersionId(version.id)}><span className="font-mono text-ink-700">v{version.version} <span className="font-sans text-ink-400">{REVIEW_LABELS[version.reviewStatus]}</span></span><time dateTime={version.createdAt} className="tabular-nums text-ink-400">{new Date(version.createdAt).toLocaleString('zh-CN', { hour12: false })}</time></button>)}</div></details>
        <div className="material-inset border-t border-cream-200 p-5">{!isLatest ? <>
          <p className="flex items-center gap-2 text-xs text-ink-500"><RotateCcw size={14} aria-hidden/>当前查看历史版本，切换至最新版本后审核。</p>
          {reviewNote && <div className="mt-3"><Field label={`v${selected.version} 审核意见草稿（已保留）`}><textarea rows={3} readOnly value={reviewNote} className={`${DELIVERY_TEXTAREA} mt-2`} /></Field><p className="mt-2 text-[11px] leading-5 text-ink-500">此意见对应当前版本，可复制后用于新版审核。</p></div>}
          <Button variant="secondary" size="sm" className="mt-3 min-h-11" onClick={() => setVersionId(null)}>查看最新版本 v{selectedLatest.version}</Button>
        </> : <><h4 className="text-sm font-semibold text-ink-800">审核这一版</h4>{selected.reviewNote && <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-ink-600">上次意见：{selected.reviewNote}</p>}<Field label="审核意见"><textarea ref={reviewRef} rows={3} maxLength={4000} className={`${DELIVERY_TEXTAREA} mt-3`} placeholder="需要核对的规格、文案或需要修改的地方…" value={reviewNote} disabled={!!busy || !reviewable} onChange={(event) => { setVersionId(selected.id); setReviewDrafts((current) => ({ ...current, [selected.id]: event.target.value })); }}/></Field><div className="mt-3 flex flex-wrap justify-end gap-2"><Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy || !reviewable} loading={busy === 'changes_requested'} onClick={() => void review('changes_requested')}>要求修改</Button><Button size="sm" className="min-h-11" disabled={!!busy || !reviewable || selected.reviewStatus === 'approved'} loading={busy === 'approved'} onClick={() => void review('approved')}><Check size={14} aria-hidden/>通过审核</Button></div></>}</div>
      </>}
    </>}</Card>
    {error && <div className="mt-3"><DeliveryError message={error} retry={() => void reload()}/></div>}
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-[11px] leading-5 text-ink-400">导出包含任务资料、方案与产物版本，不会触发平台发布。</p><div className="flex flex-wrap gap-2"><Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy} loading={busy === 'markdown'} onClick={() => void download('markdown')}><Download size={13} aria-hidden/>Markdown</Button><Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy} loading={busy === 'json'} onClick={() => void download('json')}><Download size={13} aria-hidden/>JSON</Button></div></div>
    {editor && <ArtifactEditor task={task} artifact={editor === 'new' ? undefined : editor} onClose={() => setEditor(null)} onSubmit={async (body) => { const saved = await projectsApi.saveArtifact(task.id, body); setSelectedKey(saved.artifactKey); setVersionId(null); setEditor(null); await reload(); }}/>}
  </section>;
}
function ArtifactEditor({ task, artifact, onClose, onSubmit }: {
    task: TaskDetail;
    artifact?: WorkstationArtifact;
    onClose: () => void;
    onSubmit: (input: ArtifactInput) => Promise<void>;
}) {
    const [title, setTitle] = useState(artifact?.title || '补充产物');
    const [kind, setKind] = useState<ArtifactKind>(artifact?.kind || 'markdown');
    const [content, setContent] = useState(artifact ? artifactEditorText(artifact.content) : '');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [expectedVersion, setExpectedVersion] = useState(task.version);
    const [baseArtifact, setBaseArtifact] = useState(artifact);
    const [conflict, setConflict] = useState<TaskDetail | null>(null);
    const [baseline, setBaseline] = useState(() => JSON.stringify({ title, kind, content }));
    const latestRemote = conflict && baseArtifact ? latestArtifacts(conflict.artifacts).find((item) => item.artifactKey === baseArtifact.artifactKey) : undefined;
    const requestClose = useUnsavedDelivery(JSON.stringify({ title, kind, content }) !== baseline, busy);
    return <ResponsiveModal open onClose={() => void requestClose(onClose)} title={baseArtifact ? `创建修订版 · v${baseArtifact.version + 1}` : '补充交付产物'} maxWidthClass="max-w-3xl"><form onSubmit={async (event) => { event.preventDefault(); if (busy)
        return; setBusy(true); setError(null); try {
        if (new Blob([content]).size > 950000)
            throw new Error('内容过大，请控制在 950 KB 内');
        await onSubmit({ expectedVersion, title: title.trim(), kind, content: parseArtifactContent(kind, content), sourceAssetIds: baseArtifact?.sourceAssetIds || [], ...(baseArtifact ? { artifactKey: baseArtifact.artifactKey, baseVersion: baseArtifact.version } : {}) });
    }
    catch (failure) {
        setError(friendlyError(failure));
        if ((failure as { status?: number })?.status === 409) {
            try { setConflict(await projectsApi.getTask(task.id)); } catch { /* Keep the local content if the latest version cannot be read. */ }
        }
    }
    finally {
        setBusy(false);
    } }}><ModalBody className="space-y-4"><p className="text-xs leading-5 text-ink-500">保存会创建独立版本并重新进入审核，之前的内容与审核记录保留。</p><Field label="产物名称"><Input required maxLength={160} value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)}/></Field>{!artifact && <fieldset disabled={busy}><legend className="mb-2 text-xs font-medium text-ink-600">内容格式</legend><div className="flex flex-wrap gap-3">{(['markdown', 'json'] as const).map((value) => <label key={value} className="material-inset flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-4 text-xs text-ink-700"><input type="radio" name="artifact-kind" checked={kind === value} onChange={() => setKind(value)}/>{value === 'markdown' ? 'Markdown 文档' : 'JSON 数据'}</label>)}</div></fieldset>}<Field label={kind === 'markdown' ? 'Markdown 内容' : 'JSON 内容'} hint="内容仅作为安全文档或数据展示，不执行 HTML 和脚本。"><textarea required rows={14} className={`${DELIVERY_TEXTAREA} font-mono text-xs`} disabled={busy} value={content} onChange={(event) => setContent(event.target.value)}/></Field>{error && <DeliveryError message={error}/>}{conflict && <DeliveryConflict latest={latestRemote ? `远端版本 v${latestRemote.version}\n${artifactEditorText(latestRemote.content)}` : `当前任务版本 v${conflict.version}，本次将新增独立产物。`} actionLabel={latestRemote && latestRemote.version !== baseArtifact?.version ? '载入最新产物内容' : '更新任务版本，保留输入'} onLoad={() => { if (latestRemote && latestRemote.version !== baseArtifact?.version) void requestClose(() => { const next = { title: latestRemote.title, kind: latestRemote.kind, content: artifactEditorText(latestRemote.content) }; setTitle(next.title); setKind(next.kind); setContent(next.content); setBaseArtifact(latestRemote); setBaseline(JSON.stringify(next)); setExpectedVersion(conflict.version); setConflict(null); setError(null); }); else { setExpectedVersion(conflict.version); setConflict(null); setError(null); } }}/>}</ModalBody><ModalFooter><Button type="button" variant="ghost" disabled={busy} onClick={() => void requestClose(onClose)}>取消</Button><Button type="submit" loading={busy} disabled={!title.trim() || !content.trim()}>保存新版本</Button></ModalFooter></form></ResponsiveModal>;
}
function ArtifactPreview({ artifact }: {
    artifact: WorkstationArtifact;
}) {
    if (artifact.kind === 'markdown')
        return <MarkdownArtifactPreview text={artifactEditorText(artifact.content)} />;
    if (artifact.kind === 'image')
        return <AssetPreview assetIds={artifact.sourceAssetIds}/>;
    if (artifact.kind === 'canvas') {
        const document = artifact.content && typeof artifact.content === 'object' ? artifact.content as Record<string, unknown> : {};
        return <div><p className="mb-4 text-sm text-ink-600">创作画布 · {Array.isArray(document.nodes) ? document.nodes.length : '—'} 个节点 · {Array.isArray(document.edges) ? document.edges.length : '—'} 条连线</p><pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-cream-100 p-4 font-mono text-xs leading-6 text-ink-700">{artifactEditorText(artifact.content)}</pre></div>;
    }
    return <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-cream-100 p-4 font-mono text-xs leading-6 text-ink-700">{artifactEditorText(artifact.content)}</pre>;
}
function AssetPreview({ assetIds }: {
    assetIds: string[];
}) {
    const key = assetIds.join(',');
    const loader = useMemo(() => (signal: AbortSignal) => Promise.all(assetIds.map((id) => projectsApi.getAsset(id, signal))), [key]); // Stable for the same source references.
    const resource = useDeliveryResource(loader);
    if (resource.loading)
        return <LoadingRow label="正在加载产物素材…"/>;
    if (resource.error)
        return <DeliveryError message={resource.error} retry={() => void resource.reload()}/>;
    if (!resource.data?.length)
        return <p className="text-xs text-ink-500">该产物暂无已归档图片，查看原始内容或补充素材引用。</p>;
    return <div className="grid gap-4 sm:grid-cols-2">{resource.data.map((asset) => {
            const safe = asset.moderationStatus === 'passed' && asset.cdnUrl && /^https?:\/\//i.test(asset.cdnUrl) && /^image\/(png|jpeg|webp|gif|avif)$/i.test(asset.mimeType);
            return <figure key={asset.id} className="min-w-0">{safe ? <a href={asset.cdnUrl!} target="_blank" rel="noopener noreferrer" className="block rounded-xl">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={asset.cdnUrl!} alt={asset.filename || '已归档的生成图片'} loading="lazy" className="max-h-80 w-full rounded-xl border border-cream-300 object-contain"/></a> : <p className="rounded-xl bg-cream-100 p-4 text-xs text-ink-500">该素材暂不支持图片预览</p>}<figcaption className="mt-2 truncate font-mono text-[10px] text-ink-400">{asset.id}</figcaption></figure>;
        })}</div>;
}
