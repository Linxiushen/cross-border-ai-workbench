'use client';

import { Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, CheckCircle2, ExternalLink, Info, MessageSquareText, Play, Square, Wrench } from 'lucide-react';
import { capabilitiesApi, type AgentSkill, type SkillInputProperty, type SkillRunResult } from '@/lib/agent-capabilities-api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Chip, Input, PageContainer, Skeleton } from '@/components/ui/primitives';
import { GatewaySelector, type GatewaySelection } from '@/components/agent/gateway-selector';
import { friendlyError } from '@/lib/error-message';
import { SkillIcon, requirementLabel } from '@/components/agent/skill-labels';

type DraftValue = string | number | boolean;
type InputDraft = Record<string, DraftValue>;

const MarkdownContent = dynamic(
  () => import('@/components/agent/markdown-content').then((module) => module.MarkdownContent),
  { loading: () => <p role="status" className="py-3 text-sm text-ink-500">正在渲染结果…</p> },
);

export default function SkillDetailPage() {
  return <Suspense fallback={<PageContainer width="content" className="space-y-4"><Skeleton className="h-8 w-52" /><Skeleton className="h-56 w-full" /></PageContainer>}><Inner /></Suspense>;
}

function Inner() {
  const params = useParams();
  const key = String(params.key);
  const [skill, setSkill] = useState<AgentSkill | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingReadiness, setCheckingReadiness] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [inputs, setInputs] = useState<InputDraft>({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SkillRunResult | null>(null);
  const [selection, setSelection] = useState<GatewaySelection>({});
  const [runError, setRunError] = useState<string | null>(null);
  const initializedKey = useRef<string | null>(null);
  const runRef = useRef<AbortController | null>(null);

  useEffect(() => () => runRef.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const initial = initializedKey.current !== key;
    if (initial) {
      runRef.current?.abort();
      setLoading(true);
      setSkill(null);
      setResult(null);
      setRunError(null);
      setLoadError(null);
    } else {
      setCheckingReadiness(true);
      setReadinessError(null);
    }
    const timer = window.setTimeout(async () => {
      try {
        const data = await capabilitiesApi.getSkill(key, selection, controller.signal);
        if (controller.signal.aborted) return;
        setSkill(data);
        if (initial) {
          initializedKey.current = key;
          setInputs(defaultInputs(data));
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        const message = friendlyError(cause);
        if (initial) setLoadError(message);
        else setReadinessError(message);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setCheckingReadiness(false);
        }
      }
    }, initial || !selection.connectionId ? 0 : 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [key, revision, selection.connectionId, selection.modelId]);

  const run = useCallback(async () => {
    if (!skill || runRef.current || skill.runMode !== 'direct') return;
    if (!selection.connectionId) { setRunError('请先选择模型连接。'); return; }
    const missing = skill.inputSchema.required.filter((name) => inputs[name] === undefined || inputs[name] === '');
    if (missing.length) {
      setRunError(`请填写：${missing.map((name) => skill.inputSchema.properties[name]?.title ?? name).join('、')}`);
      return;
    }
    const payload = Object.fromEntries(Object.entries(inputs).filter(([, value]) => value !== '')) as Record<string, string | number | boolean>;
    const controller = new AbortController();
    runRef.current = controller;
    setRunning(true);
    setRunError(null);
    setResult(null);
    try {
      const response = await capabilitiesApi.runSkill(key, payload, {
        connectionId: selection.connectionId,
        modelId: selection.modelId?.trim() || undefined,
        profileId: skill.defaultProfileId,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setResult(response);
      if (!response.ran) toast.error(response.message ?? '运行失败');
    } catch (cause) {
      if (!controller.signal.aborted) setRunError(friendlyError(cause));
    } finally {
      if (runRef.current === controller) {
        runRef.current = null;
        setRunning(false);
      }
    }
  }, [inputs, key, selection.connectionId, selection.modelId, skill]);

  if (loading) return <PageContainer width="content" className="space-y-4"><Skeleton className="h-8 w-52" /><Skeleton className="h-28 w-full" /><Skeleton className="h-72 w-full" /></PageContainer>;
  if (!skill) return <PageContainer width="narrow"><Link href="/skills" className="inline-flex min-h-10 items-center gap-2 text-xs text-ink-500 hover:text-ink-900"><ArrowLeft size={14} aria-hidden />技能库</Link><Card className="mt-4 p-6"><div className="flex items-start gap-3"><AlertCircle className="mt-0.5 shrink-0 text-red-600" size={20} aria-hidden /><div><h1 className="text-base font-semibold text-ink-900">{loadError ? '技能读取失败' : '技能不存在'}</h1><p className="mt-1 text-xs leading-6 text-ink-500">{loadError ?? '目录中没有这个技能入口。'}</p>{loadError && <Button variant="secondary" className="mt-4" onClick={() => setRevision((value) => value + 1)}>重新读取</Button>}</div></div></Card></PageContainer>;

  const reserved = skill.status === 'reserved';
  const chatOnly = skill.runMode === 'agent-chat';
  const blocked = skill.readiness.status === 'blocked';
  const canRun = skill.directRunAvailable && !!selection.connectionId && !checkingReadiness && !readinessError && !running;
  const chatHref = `/chat?skill=${encodeURIComponent(key)}&profile=${encodeURIComponent(skill.defaultProfileId)}`;

  return <PageContainer width="content">
    <Link href="/skills" className="inline-flex min-h-10 items-center gap-2 text-xs text-ink-500 hover:text-ink-900"><ArrowLeft size={14} aria-hidden />技能库</Link>

    <header className="mt-2 border-b border-cream-300 pb-6">
      <div className="flex items-start gap-4"><span className="material-inset flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-ink-700"><SkillIcon icon={skill.icon} size={24} /></span><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold text-ink-900">{skill.name}</h1><Chip>{skill.category}</Chip><ReadinessChip skill={skill} /></div><p className="mt-2 max-w-3xl text-sm leading-6 text-ink-500">{skill.description}</p></div></div>
    </header>

    <div className="mt-6 grid min-w-0 gap-7 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0 space-y-5">
        {reserved ? <Card className="p-6"><div className="flex items-start gap-3"><Info size={20} className="mt-0.5 shrink-0 text-ink-500" aria-hidden /><div><h2 className="text-sm font-semibold text-ink-900">该目录入口尚未配置</h2><p className="mt-1 text-xs leading-6 text-ink-500">只有经过评审的指令、输入契约和工具授权加入内置目录后，技能才会开放执行。</p></div></div></Card>
          : chatOnly ? <Card className="p-6"><div className="flex items-start gap-3"><MessageSquareText size={20} className="mt-0.5 shrink-0 text-claude-600" aria-hidden /><div className="min-w-0"><h2 className="text-sm font-semibold text-ink-900">在 Agent 对话中执行</h2><p className="mt-1 text-xs leading-6 text-ink-500">此技能依赖文件、已绑定数据或交互审批，对话会保留上传、工具进度和人工确认。</p><Link href={chatHref} className={`mt-4 inline-flex min-h-10 items-center gap-2 rounded-full px-5 text-sm font-medium ${blocked ? 'pointer-events-none bg-ink-300 text-white' : 'material-button bg-ink-900 text-white hover:bg-ink-800'}`} aria-disabled={blocked}><MessageSquareText size={14} aria-hidden />打开 Agent 对话</Link></div></div><ExpectedInputs skill={skill} /></Card>
          : <Card className="p-5 sm:p-6"><form onSubmit={(event) => { event.preventDefault(); void run(); }}><div className="mb-5 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold text-ink-900">运行技能</h2><p className="mt-1 text-[11px] text-ink-500">使用推荐分工：{skill.defaultProfileId}</p></div>{checkingReadiness && <span className="text-[11px] text-ink-400">正在检查模型…</span>}</div><GatewaySelector value={selection} onChange={setSelection} disabled={running} />
            <div className="mt-5 grid gap-4">{Object.entries(skill.inputSchema.properties).map(([name, property]) => <SkillField key={name} name={name} property={property} required={skill.inputSchema.required.includes(name)} value={inputs[name]} disabled={running} onChange={(value) => setInputs((current) => ({ ...current, [name]: value }))} />)}</div>
            {readinessError && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-xs leading-5 text-red-700">模型准备状态检查失败：{readinessError}</p>}
            {runError && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-xs leading-5 text-red-700">{runError}</p>}
            <div className="mt-5 flex flex-wrap justify-end gap-2"><Link href={chatHref} className="inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-xs font-medium text-ink-600 hover:bg-cream-100"><MessageSquareText size={14} aria-hidden />转到 Agent</Link>{running && <Button type="button" variant="secondary" onClick={() => runRef.current?.abort()}><Square size={13} aria-hidden />取消</Button>}<Button type="submit" loading={running} disabled={!canRun}><Play size={14} aria-hidden />运行技能</Button></div>
          </form></Card>}

        {!!skill.instructions && <details className="rounded-xl border border-cream-300 bg-cream-100/70 p-5 text-xs text-ink-600"><summary className="w-fit cursor-pointer font-medium text-ink-700">技能指令与工具授权</summary><p className="mt-4 whitespace-pre-wrap leading-7">{skill.instructions}</p>{!!skill.tools.length && <p className="mt-4 break-words border-t border-cream-300 pt-3 leading-6"><Wrench size={12} className="mr-1 inline" aria-hidden />{skill.tools.join(' · ')}</p>}</details>}

        {result && (result.output || result.conversationId) && <Card className="p-5 sm:p-6"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-semibold text-ink-900">{result.ran ? '执行结果' : '部分结果'}</h2><ResultMeta result={result} /></div>{result.output && <MarkdownContent text={result.output} />}{!!result.warnings?.length && <ul className="mt-4 space-y-1 text-xs leading-6 text-amber-700">{result.warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul>}{result.conversationId && <Link href={`/chat?c=${encodeURIComponent(result.conversationId)}`} className="mt-4 inline-flex items-center gap-1 text-xs text-ink-600 underline">查看保存的任务记录<ExternalLink size={11} aria-hidden /></Link>}</Card>}
        {result && !result.ran && result.message && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-6 text-amber-800">{result.message}</p>}
      </div>

      <aside className="min-w-0 space-y-6 lg:border-l lg:border-cream-300 lg:pl-6">
        <section><div className="flex items-center justify-between gap-2"><h2 className="text-xs font-semibold text-ink-900">执行检查</h2><ReadinessChip skill={skill} compact /></div><div className="mt-3 space-y-3"><IssueList skill={skill} />{!skill.readiness.blockers.length && !skill.readiness.warnings.length && <p className="flex items-start gap-2 text-xs leading-5 text-emerald-700"><CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden />当前依赖均已就绪。</p>}</div></section>
        {!!skill.dependencyStatus.length && <section className="border-t border-cream-300 pt-5"><h2 className="text-xs font-semibold text-ink-900">依赖状态</h2><dl className="mt-3 space-y-2">{skill.dependencyStatus.map((dependency) => <div key={dependency.name} className="flex items-start justify-between gap-3 text-[11px] leading-5"><dt className="text-ink-500">{requirementLabel(dependency.name)}</dt><dd className={dependency.status === 'missing' || dependency.status === 'unsupported' ? 'text-red-700' : dependency.status === 'verified' || dependency.status === 'configured' ? 'text-emerald-700' : 'text-amber-700'}>{dependencyStatusLabel(dependency.status)}</dd></div>)}</dl></section>}
        <section className="border-t border-cream-300 pt-5"><h2 className="text-xs font-semibold text-ink-900">版本与来源</h2><dl className="mt-3 space-y-2 text-[11px] leading-5"><div className="flex justify-between gap-3"><dt className="text-ink-500">版本</dt><dd className="text-ink-700">v{skill.version}</dd></div><div className="flex justify-between gap-3"><dt className="text-ink-500">许可证</dt><dd className="text-ink-700">{skill.license}</dd></div></dl>{skill.sourceUrl.startsWith('https://') && <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[11px] text-ink-600 underline">查看内置来源<ExternalLink size={10} aria-hidden /></a>}<p className="mt-3 text-[11px] leading-5 text-ink-400">来源链接仅用于审计；运行时只使用当前服务已注册的工具。</p></section>
      </aside>
    </div>
  </PageContainer>;
}

function SkillField({ name, property, required, value, disabled, onChange }: { name: string; property: SkillInputProperty; required: boolean; value: DraftValue | undefined; disabled: boolean; onChange: (value: DraftValue) => void }) {
  const id = useId();
  const descriptionId = property.description ? `${id}-description` : undefined;
  const label = <label htmlFor={id} className="block text-xs font-medium text-ink-700">{property.title}{required && <span className="ml-1 text-red-600" aria-label="必填">*</span>}</label>;
  const common = { id, name, required, disabled, 'aria-describedby': descriptionId };
  let control;
  if (property.type === 'boolean') {
    control = <input {...common} type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} className="h-4 w-4 accent-ink-900" />;
  } else if (property.enum?.length) {
    control = <select {...common} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} className="material-input h-11 w-full rounded-[14px] border border-cream-300/70 bg-cream-100 px-3.5 text-sm text-ink-900 shadow-inset focus:border-claude-300 focus:bg-white focus:outline-none focus:shadow-ringClaude disabled:cursor-not-allowed disabled:bg-cream-200"><option value="" disabled>请选择</option>{property.enum.map((option) => <option key={option} value={option}>{property.enumLabels?.[option] ?? option}</option>)}</select>;
  } else if (property.type === 'number') {
    control = <Input {...common} type="number" step="any" min={property.minimum} max={property.maximum} value={typeof value === 'number' ? value : ''} onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))} />;
  } else if (property.format === 'single-line') {
    control = <Input {...common} type="text" minLength={property.minLength} maxLength={property.maxLength} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />;
  } else {
    control = <textarea {...common} minLength={property.minLength} maxLength={property.maxLength} rows={5} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} className="material-input w-full resize-y rounded-[14px] border border-cream-300/70 bg-cream-100 px-3.5 py-3 text-sm leading-6 text-ink-900 shadow-inset focus:border-claude-300 focus:bg-white focus:outline-none focus:shadow-ringClaude disabled:cursor-not-allowed disabled:bg-cream-200" />;
  }
  return <div className="space-y-1.5">{property.type === 'boolean' ? <label htmlFor={id} className="flex min-h-10 items-center gap-2 text-xs font-medium text-ink-700">{control}{property.title}</label> : <>{label}{control}</>}{property.description && <p id={descriptionId} className="text-[11px] leading-5 text-ink-400">{property.description}</p>}</div>;
}

function ReadinessChip({ skill, compact = false }: { skill: AgentSkill; compact?: boolean }) {
  const state = skill.status === 'reserved'
    ? { label: '待配置', tone: 'neutral' as const, icon: Info }
    : skill.readiness.status === 'blocked'
      ? { label: '受阻', tone: 'danger' as const, icon: AlertCircle }
      : skill.runMode === 'agent-chat'
        ? { label: 'Agent 对话', tone: 'orange' as const, icon: MessageSquareText }
        : skill.readiness.status === 'attention'
          ? { label: '待验证', tone: 'warn' as const, icon: AlertCircle }
          : { label: '已就绪', tone: 'success' as const, icon: CheckCircle2 };
  const Icon = state.icon;
  return <Chip tone={state.tone} className={compact ? 'px-2 py-0.5' : undefined}><Icon size={11} aria-hidden />{state.label}</Chip>;
}

function IssueList({ skill }: { skill: AgentSkill }) {
  return <>{skill.readiness.blockers.map((issue) => <div key={issue.code} className="text-xs leading-5 text-red-700"><p className="flex items-start gap-2"><AlertCircle size={13} className="mt-1 shrink-0" aria-hidden /><span>{issue.message}</span></p>{issue.setupPath && <Link href={issue.setupPath} className="ml-5 mt-1 inline-flex items-center gap-1 text-[11px] text-ink-600 underline">完成配置<ExternalLink size={10} aria-hidden /></Link>}</div>)}{skill.readiness.warnings.map((issue) => <div key={issue.code} className="text-xs leading-5 text-amber-700"><p className="flex items-start gap-2"><Info size={13} className="mt-1 shrink-0" aria-hidden /><span>{issue.message}</span></p>{issue.setupPath && issue.code !== 'agent-chat-required' && <Link href={issue.setupPath} className="ml-5 mt-1 inline-flex items-center gap-1 text-[11px] text-ink-600 underline">查看设置<ExternalLink size={10} aria-hidden /></Link>}</div>)}</>;
}

function ExpectedInputs({ skill }: { skill: AgentSkill }) {
  return <div className="mt-5 border-t border-cream-300 pt-4"><h3 className="text-[11px] font-medium text-ink-600">任务需提供</h3><ul className="mt-2 grid gap-1 text-[11px] leading-5 text-ink-500 sm:grid-cols-2">{Object.entries(skill.inputSchema.properties).map(([name, property]) => <li key={name}>{property.title}{skill.inputSchema.required.includes(name) ? ' · 必填' : ' · 可选'}</li>)}</ul></div>;
}

function ResultMeta({ result }: { result: SkillRunResult }) {
  const parts = [result.model, result.toolCalls ? `${result.toolCalls} 次工具` : undefined, result.durationMs ? `${(result.durationMs / 1000).toFixed(1)}s` : undefined].filter(Boolean);
  return parts.length ? <span className="text-[11px] tabular-nums text-ink-400">{parts.join(' · ')}</span> : null;
}

function defaultInputs(skill: AgentSkill): InputDraft {
  return Object.fromEntries(Object.entries(skill.inputSchema.properties).map(([name, property]) => [name, property.default ?? (property.type === 'boolean' ? false : '')]));
}

function dependencyStatusLabel(status: AgentSkill['dependencyStatus'][number]['status']): string {
  return ({ missing: '缺少', configured: '已配置', verified: '已验证', 'not-verified': '待验证', 'requires-input': '运行时提供', unsupported: '不支持' })[status];
}
