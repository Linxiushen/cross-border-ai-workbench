'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, ExternalLink, Plus, Radio, RefreshCw, Rss, Trash2 } from 'lucide-react';
import { informationApi, type InformationKind, type InformationPreview, type InformationSource } from '@/lib/information-api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, EmptyState, Field, Input, LoadingRow, PageContainer, PageHeader, SectionTitle } from '@/components/ui/primitives';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/toast';
import { DeliveryError, useDeliveryResource } from '@/components/workstation/delivery-ui';
import { InformationPlayer } from '@/components/workstation/information-brief';

const KINDS = [{ id: 'feed', label: '资讯订阅' }, { id: 'video', label: '视频直链' }, { id: 'audio', label: '音频直链' }, { id: 'link', label: '链接卡片' }] as const;
// Intent: workspace admins turn a known URL into an auditable briefing.
// Hierarchy: actual content leads; source management and one-step setup follow.
// Palette/depth: existing cream/ink tokens and quiet cards, without new accents.
// Type/spacing: 14px body with weight hierarchy, 4px rhythm and 20px panel padding.
export default function InformationPage() {
  const load = useCallback(async (signal: AbortSignal) => {
    const [settings, presets, digest] = await Promise.all([informationApi.list(signal), informationApi.presets(signal), informationApi.digest(signal)]);
    return { ...settings, presets, digest };
  }, []);
  const resource = useDeliveryResource(load);
  const data = resource.data;
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<InformationKind>('feed');
  const [inOpening, setInOpening] = useState(true);
  const [preview, setPreview] = useState<InformationPreview | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const canManage = data?.canManage ?? false;
  const sources = data?.sources ?? [];
  const act = async (key: string, fn: () => Promise<unknown>, success?: string) => {
    if (busy) return;
    setBusy(key); setError('');
    try { await fn(); await resource.reload(); if (success) toast.success(success); }
    catch (err) { setError(friendlyError(err)); }
    finally { setBusy(''); }
  };
  const previewSource = async () => {
    if (busy || !url.trim()) return;
    setBusy('preview'); setError(''); setPreview(null);
    try { setPreview(await informationApi.preview({ url: url.trim(), kind })); }
    catch (err) { setError(friendlyError(err)); }
    finally { setBusy(''); }
  };
  const remove = async (source: InformationSource) => {
    if (await confirmDialog({ title: `移除“${source.name}”？`, body: '移除工作空间中的来源配置和缓存，原网站内容不受影响。', confirmText: '移除来源', danger: true })) await act(source.id, () => informationApi.remove(source.id));
  };
  return <PageContainer width="wide">
    <PageHeader eyebrow="INFORMATION DESK" title="把值得关注的信息，放在开工之前。" subtitle="订阅模型、工具和行业来源。每条内容保留出处与更新时间，随时阅读、朗读或播放。" actions={<Button variant="secondary" loading={resource.loading} onClick={() => void resource.reload()}><RefreshCw size={14} aria-hidden/>同步面板</Button>}/>
    {error && <p role="alert" className="mb-5 rounded-xl bg-cream-100 p-4 text-sm leading-6 text-ink-700">{error}</p>}
    {resource.loading && !data ? <LoadingRow label="正在整理资讯来源…"/> : resource.error ? <DeliveryError message={resource.error} retry={() => void resource.reload()}/> : data && <>
      <InformationPlayer digest={data.digest}/>
      <div className="mt-8 grid min-w-0 items-start gap-8 xl:grid-cols-[minmax(0,1.3fr)_minmax(300px,1fr)]">
        <section className="min-w-0" aria-labelledby="sources-heading">
          <SectionTitle title={<span id="sources-heading">我的信息来源 <span className="ml-2 font-normal tabular-nums text-ink-400">{sources.length} / {data.sourceLimit}</span></span>} hint={`订阅每 ${data.refreshMinutes} 分钟检查更新，失败时保留上次内容。`}/>
          {!sources.length ? <Card><EmptyState icon="↗" title="从一个可信来源开始" hint="粘贴订阅地址并预览，或选择下方的官方来源。不会自动订阅或自动播放声音。"/></Card> : <div className="space-y-3">{sources.map((source) => <Card key={source.id} className="p-5">
            <div className="flex min-w-0 items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Rss size={14} className="text-ink-500" aria-hidden/><h3 className="text-sm font-semibold text-ink-800">{source.name}</h3><span className="rounded-full bg-cream-100 px-2 py-1 text-[10px] text-ink-500">{KINDS.find((item) => item.id === source.kind)?.label}</span></div><a href={source.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded text-xs text-ink-400 hover:text-ink-800"><span className="truncate">{source.url}</span><ExternalLink size={12} className="shrink-0" aria-hidden/></a></div><span className="shrink-0 text-[11px] text-ink-500">{!source.enabled ? '已停用' : source.lastError ? '同步异常' : source.kind === 'feed' ? `${source.items.length} 条内容` : '已配置'}</span></div>
            <p className="mt-3 text-[11px] leading-5 text-ink-500">{source.lastError || (source.lastFetchedAt ? `最后同步 ${new Date(source.lastFetchedAt).toLocaleString('zh-CN')}` : '打开原文或在播报中播放；由来源提供访问权限。')}</p>
            {canManage && <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><div className="flex flex-wrap gap-4 text-xs text-ink-600"><label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={source.enabled} disabled={Boolean(busy)} onChange={(event) => void act(source.id, () => informationApi.update(source.id, { enabled: event.target.checked }))} className="accent-ink-800"/>启用</label><label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={source.inOpening} disabled={Boolean(busy)} onChange={(event) => void act(source.id, () => informationApi.update(source.id, { inOpening: event.target.checked }))} className="accent-ink-800"/>加入开屏播报</label></div><div className="flex gap-1">{source.kind === 'feed' && <Button variant="ghost" className="min-h-11" disabled={Boolean(busy) || !source.enabled} loading={busy === source.id} onClick={() => void act(source.id, () => informationApi.refresh(source.id))}><RefreshCw size={13} aria-hidden/>刷新来源</Button>}<Button variant="ghost" className="h-11 w-11 px-0" aria-label={`移除${source.name}`} disabled={Boolean(busy)} onClick={() => void remove(source)}><Trash2 size={14}/></Button></div></div>}
          </Card>)}</div>}
          <div className="mt-7"><SectionTitle title="从公开来源开始" hint="先查看预览，再决定是否加入工作空间。"/><div className="space-y-2">{data.presets.map((preset) => <button key={preset.url} type="button" disabled={!canManage || Boolean(busy)} onClick={() => { setUrl(preset.url); setName(preset.name); setKind(preset.kind); setPreview(null); setError(''); document.getElementById('source-url')?.focus(); }} className="material-inset flex w-full items-center justify-between gap-4 rounded-xl p-4 text-left focus-visible:outline-none focus-visible:shadow-ringClaude disabled:opacity-50"><span><span className="block text-sm font-medium text-ink-800">{preset.name}</span><span className="mt-1 block text-xs leading-5 text-ink-500">{preset.description}</span></span><ArrowRight size={15} className="shrink-0 text-ink-500" aria-hidden/></button>)}</div></div>
        </section>
        <aside className="min-w-0"><Card className="p-5 sm:p-6"><div className="flex items-center gap-2"><Plus size={17} aria-hidden/><h2 className="text-base font-semibold text-ink-900">添加来源</h2></div><p className="mt-2 text-xs leading-6 text-ink-500">资讯支持 RSS、Atom、JSON Feed，也会寻找网页声明的订阅源。音视频请使用公开直链。</p>
          {!canManage ? <p className="mt-5 rounded-xl bg-cream-100 p-4 text-sm text-ink-600">当前账号可阅读简报。添加或修改来源，请联系工作空间管理员。</p> : <form className="mt-5 space-y-4" onSubmit={(event) => { event.preventDefault(); if (!preview) void previewSource(); else void act('create', async () => { await informationApi.create({ url: preview.url, kind, name: name.trim() || undefined, inOpening }); setUrl(''); setName(''); setPreview(null); }, '信息来源已添加'); }}>
            <fieldset disabled={Boolean(busy)}><legend className="mb-2 text-xs font-medium text-ink-600">内容类型</legend><div className="grid grid-cols-2 gap-2">{KINDS.map((item) => <button type="button" key={item.id} aria-pressed={kind === item.id} onClick={() => { setKind(item.id); setPreview(null); }} className={`min-h-11 rounded-xl border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:shadow-ringClaude ${kind === item.id ? 'border-ink-500/30 bg-cream-200 text-ink-900' : 'border-cream-200 bg-white text-ink-500 hover:bg-cream-100'}`}>{item.label}</button>)}</div></fieldset>
            <Field label="来源 URL" htmlFor="source-url"><Input id="source-url" type="url" required maxLength={2000} placeholder={kind === 'feed' ? 'https://example.com/feed.xml' : 'https://example.com/media.mp4'} value={url} disabled={Boolean(busy)} onChange={(event) => { setUrl(event.target.value); setPreview(null); setError(''); }}/></Field>
            <Field label="显示名称（可选）"><Input maxLength={80} placeholder="例如：开源模型周报" value={name} disabled={Boolean(busy)} onChange={(event) => setName(event.target.value)}/></Field>
            <label className="inline-flex min-h-11 items-center gap-2 text-xs text-ink-600"><input type="checkbox" checked={inOpening} disabled={Boolean(busy)} onChange={(event) => setInOpening(event.target.checked)} className="accent-ink-800"/>在工作台开屏播报中展示</label>
            {preview && <div className="material-inset rounded-xl p-4"><p className="flex items-center gap-2 text-xs font-medium text-ink-700"><Check size={14} aria-hidden/>{kind === 'feed' ? '订阅源解析成功' : '链接格式已确认'}</p><p className="mt-2 text-sm font-semibold text-ink-900">{preview.title}</p><p className="mt-1 text-xs text-ink-500">{kind === 'feed' ? `${preview.entries.length} 条可读内容` : '媒体播放能力以来源实际提供为准'}</p>{preview.entries[0] && <p className="mt-3 line-clamp-3 text-xs leading-6 text-ink-600">{preview.entries[0].title}</p>}</div>}
            <Button type="submit" className="min-h-11 w-full" loading={busy === 'preview' || busy === 'create'} disabled={Boolean(busy) || !url.trim() || sources.length >= data.sourceLimit}>{preview ? <Plus size={14} aria-hidden/> : <Radio size={14} aria-hidden/>}{preview ? '保存并加入工作空间' : '预览来源'}</Button>
            <p className="text-[11px] leading-5 text-ink-400">仅订阅公开内容，不填写密钥或登录凭据。资讯不会自动进入 Agent 的指令上下文。</p>
          </form>}
        </Card><Link href="/connections" className="mt-4 flex min-h-11 items-center justify-between rounded-xl px-3 text-xs text-ink-500 hover:bg-cream-100">接下来：配置模型与工具<ArrowRight size={13} aria-hidden/></Link></aside>
      </div>
    </>}
  </PageContainer>;
}
