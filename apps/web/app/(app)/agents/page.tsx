'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Blocks, Bot, Cable, CheckCircle2, CircleAlert, ExternalLink, RefreshCw, Search, ShieldCheck, Wrench } from 'lucide-react';
import { capabilitiesApi, type AgentCapabilities, type AgentSkill } from '@/lib/agent-capabilities-api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, Chip, Input, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';
import { requirementLabel } from '@/components/agent/skill-labels';

const LINK_STYLE = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-white px-4 text-xs font-medium text-ink-700 shadow-soft hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude';

export default function AgentsPage() {
  const [data, setData] = useState<AgentCapabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<'agents' | 'skills' | 'tools'>('agents');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    capabilitiesApi.get(controller.signal).then(setData).catch((cause) => { if (!controller.signal.aborted) setError(friendlyError(cause)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);
  const activeSkills = data?.skills.filter((skill) => skill.status === 'active') ?? [];
  const needle = query.trim().toLowerCase();
  const profiles = data?.profiles.filter((profile) => `${profile.name} ${profile.description}`.toLowerCase().includes(needle)) ?? [];
  const skills = activeSkills.filter((skill) => `${skill.name} ${skill.description} ${skill.category}`.toLowerCase().includes(needle));
  const tools = useMemo(() => data?.tools.filter((tool) => `${tool.name} ${tool.description}`.toLowerCase().includes(needle)) ?? [], [data, needle]);

  return <PageContainer width="wide">
    <PageHeader eyebrow="AGENTS & CAPABILITIES" title="Agent 与技能" subtitle="为目标选对分工，为任务组合能力。每一步都有明确的模型、工具和执行边界。" actions={<><Button variant="secondary" onClick={() => setRevision((n) => n + 1)} disabled={loading}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />刷新能力</Button><Link href="/chat" className={`${LINK_STYLE} !bg-ink-900 !text-white`}>开始任务<ArrowRight size={14} aria-hidden /></Link></>} />

    <section className="material-card tone-lavender mb-8 overflow-hidden p-6 sm:p-8" aria-labelledby="execution-contract">
      <div className="grid gap-7 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <div><p className="text-[11px] font-medium tracking-eyebrow text-ink-500">你的执行契约</p><h2 id="execution-contract" className="mt-3 text-2xl font-semibold tracking-tight text-ink-900">能力可组合，执行可追踪。</h2><p className="mt-3 max-w-lg text-sm leading-7 text-ink-600">选择模型和 Agent，按需添加技能。工作站将专业指令、可用工具和审批反馈带进同一条任务轨道。</p></div>
        <ol className="grid content-center gap-2 sm:grid-cols-3" aria-label="任务配置顺序">
          {[{ number: '01', label: '连接模型', text: '发现模型，验证生成与工具调用', href: '/connections', icon: Cable }, { number: '02', label: '选择分工', text: '用专业指令与工具范围约束任务', href: '#team', icon: Bot }, { number: '03', label: '添加工具', text: '真实 MCP 服务，按需确认调用', href: '/settings/mcp-client', icon: Wrench }].map((step) => <li key={step.number}><Link href={step.href} className="block h-full rounded-2xl bg-white/70 p-4 shadow-soft transition-colors hover:bg-white focus-visible:outline-none focus-visible:shadow-ringClaude"><div className="flex items-center justify-between text-ink-500"><step.icon size={18} aria-hidden /><span className="font-mono text-[11px]">{step.number}</span></div><p className="mt-5 text-sm font-semibold text-ink-800">{step.label}</p><p className="mt-2 text-xs leading-5 text-ink-500">{step.text}</p></Link></li>)}
        </ol>
      </div>
    </section>

    <div id="team" className="mb-6 flex scroll-mt-6 flex-col justify-between gap-4 sm:flex-row sm:items-center">
      <div className="material-inset flex w-fit max-w-full flex-wrap gap-1 rounded-full p-1" aria-label="能力分类">{([{ id: 'agents', label: 'Agent 团队', count: data?.profiles.length }, { id: 'skills', label: '任务技能', count: activeSkills.length }, { id: 'tools', label: '工具目录', count: data?.tools.length }] as const).map((item) => <button type="button" key={item.id} aria-pressed={tab === item.id} onClick={() => { setTab(item.id); setQuery(''); }} className={`min-h-10 rounded-full px-4 text-xs font-medium focus-visible:outline-none focus-visible:shadow-ringClaude ${tab === item.id ? 'bg-ink-900 text-white shadow-soft' : 'text-ink-600 hover:bg-white/70'}`}>{item.label}{!loading && data && <span className="ml-2 opacity-60">{item.count}</span>}</button>)}</div>
      <div className="relative w-full sm:w-64"><Search size={14} className="pointer-events-none absolute left-3 top-3 text-ink-400" aria-hidden /><Input type="search" aria-label="搜索 Agent、技能或工具" placeholder="搜索当前能力" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" /></div>
    </div>

    {loading ? <Card><LoadingRow label="正在读取真实能力与工具清单…" /></Card> : error ? <Card className="p-6" role="alert"><p className="flex items-center gap-2 text-sm font-medium text-ink-800"><CircleAlert size={16} aria-hidden />能力目录暂不可用</p><p className="mt-2 break-words text-xs leading-6 text-ink-500">{error}</p><Button variant="secondary" size="sm" className="mt-3" onClick={() => setRevision((n) => n + 1)}>重新读取</Button></Card> : tab === 'agents' ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{profiles.map((profile) => <Card key={profile.id} className="flex min-w-0 flex-col p-6">
      <div className="flex items-start justify-between gap-3"><span className="material-inset flex h-12 w-12 items-center justify-center rounded-2xl text-ink-700"><Bot size={23} aria-hidden /></span><Chip>{profile.maxSteps} 步上限</Chip></div>
      <h2 className="mt-5 text-lg font-semibold tracking-tight text-ink-900">{profile.name}</h2><p className="mt-2 flex-1 text-xs leading-6 text-ink-500">{profile.description}</p>
      <div className="mt-5 space-y-2 border-t border-cream-200 pt-4 text-[11px] leading-5 text-ink-500"><p className="flex items-center gap-2"><CheckCircle2 size={13} aria-hidden />{profile.modelRequirements.toolCalling ? '需要支持工具调用的模型' : '支持对话与任务分析'}</p><p className="flex items-center gap-2"><ShieldCheck size={13} aria-hidden />{profile.supportsExternalTools ? '可组合已连接的外部 MCP' : '使用此分工限定的内置工具'}</p></div>
      <details className="mt-3 text-xs text-ink-500"><summary className="w-fit cursor-pointer rounded py-1 focus-visible:shadow-ringClaude">查看工具范围</summary><div className="mt-2 flex max-h-36 flex-wrap gap-1.5 overflow-auto">{profile.toolNames.length ? profile.toolNames.map((name) => <code key={name} className="break-all rounded bg-cream-100 px-2 py-1 text-[10px]">{name}</code>) : <p className="leading-5">由当前模型完成推理和内容任务。</p>}</div></details>
      <Link href={`/chat?profile=${encodeURIComponent(profile.id)}`} className={`${LINK_STYLE} mt-5 !bg-cream-100`}>交给{profile.name}<ArrowRight size={13} aria-hidden /></Link>
    </Card>)}{!profiles.length && <EmptyResults />}</div> : tab === 'skills' ? <div className="grid gap-4 lg:grid-cols-2">{skills.map((skill) => <SkillCard key={skill.key} skill={skill} />)}{!skills.length && <EmptyResults />}</div> : <Card className="overflow-hidden"><div className="border-b border-cream-200 px-5 py-4 text-xs leading-6 text-ink-500">此处列出已注册工具；注册不代表上游凭据可用。连接配置变化后，请重新测试 MCP 并刷新此页。</div><div className="divide-y divide-cream-200">{tools.map((tool) => <div key={tool.name} className="flex min-w-0 flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start"><Wrench size={16} className="mt-1 shrink-0 text-ink-400" aria-hidden /><div className="min-w-0 flex-1"><h3 className="break-all font-mono text-xs font-medium text-ink-800">{tool.name}</h3><p className="mt-1 text-xs leading-6 text-ink-500">{tool.description}</p></div><div className="flex shrink-0 flex-wrap gap-1.5"><Chip>{tool.source === 'external' ? '外部 MCP / HTTP' : '内置工具'}</Chip>{tool.requiresApproval && <Chip>调用前确认</Chip>}</div></div>)}{!tools.length && <EmptyResults />}</div></Card>}

    <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-cream-300 pt-5 text-xs text-ink-500"><p className="flex items-center gap-2"><ShieldCheck size={14} aria-hidden />专业分工需要明确选择模型连接。图像与视频使用各自服务配置。</p><div className="flex flex-wrap gap-4"><Link href="/settings/mcp-client" className="inline-flex min-h-8 items-center gap-1 hover:text-ink-900">MCP 连接<ArrowRight size={12} aria-hidden /></Link><Link href="/skills" className="inline-flex min-h-8 items-center gap-1 hover:text-ink-900">全部技能库<Blocks size={12} aria-hidden /></Link></div></div>
  </PageContainer>;
}

function SkillCard({ skill }: { skill: AgentSkill }) {
  return <Card className="flex min-w-0 flex-col p-6"><div className="flex items-start justify-between gap-3"><span className="flex items-center gap-2 text-xs text-ink-500"><Blocks size={17} aria-hidden />{skill.category}</span><Chip>{skill.missingDependencies?.length ? '需要配置' : '可选择'}</Chip></div><h2 className="mt-4 text-lg font-semibold tracking-tight text-ink-900">{skill.name}</h2><p className="mt-2 text-xs leading-6 text-ink-500">{skill.description}</p>{skill.inputHint && <p className="material-inset mt-4 rounded-xl p-3 text-xs leading-6 text-ink-600">{skill.inputHint}</p>}{!!skill.missingDependencies?.length && <p className="mt-3 text-xs leading-5 text-amber-700">缺少：{skill.missingDependencies.map(requirementLabel).join('、')}</p>}
    <details className="mt-4 text-xs text-ink-500"><summary className="w-fit cursor-pointer rounded py-1 focus-visible:shadow-ringClaude">查看技能指令与依赖</summary><div className="mt-3 space-y-3"><p className="whitespace-pre-wrap leading-6">{skill.instructions || '此技能的详细指令将在执行时加载。'}</p>{!!skill.tools.length && <p className="break-words leading-6">工具：{skill.tools.join(' · ')}</p>}{!!skill.requirements?.length && <p className="leading-6">依赖：{skill.requirements.map(requirementLabel).join(' · ')}</p>}{skill.sourceUrl?.startsWith('https://') && <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink-900">技能来源{skill.license ? ` · ${skill.license}` : ''}<ExternalLink size={12} aria-hidden /></a>}</div></details>
    <Link href={`/chat?skill=${encodeURIComponent(skill.key)}`} className={`${LINK_STYLE} mt-5 !bg-cream-100`}>使用此技能<ArrowRight size={13} aria-hidden /></Link>
  </Card>;
}

function EmptyResults() { return <div className="col-span-full px-6 py-12 text-center text-sm text-ink-500">没有匹配的能力，试试其他关键词。</div>; }
