'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Blocks, CheckCircle2, MessagesSquare, RefreshCw, Search, Wrench } from 'lucide-react';
import { capabilitiesApi, type AgentSkill } from '@/lib/agent-capabilities-api';
import { friendlyError } from '@/lib/error-message';
import { Button, Card, Chip, Input, LoadingRow, PageContainer, PageHeader } from '@/components/ui/primitives';
import { LoadError } from '@/components/ui/load-error';
import { SkillIcon } from '@/components/agent/skill-labels';

export default function SkillsPage() {
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [showReserved, setShowReserved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    capabilitiesApi.get(controller.signal).then((result) => {
      if (!controller.signal.aborted) setSkills(result.skills);
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(friendlyError(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  const active = skills.filter((skill) => skill.status === 'active');
  const reserved = skills.filter((skill) => skill.status === 'reserved');
  const executableCount = active.filter((skill) => skill.executable).length;
  const attentionCount = active.filter((skill) => skill.readiness.status === 'attention').length;
  const blockedCount = active.filter((skill) => skill.readiness.status === 'blocked').length;
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return skills.filter((skill) => `${skill.name} ${skill.description} ${skill.category}`.toLocaleLowerCase().includes(needle));
  }, [skills, query]);
  const activeGroups = groupSkills(visible.filter((skill) => skill.status === 'active'));
  const reservedGroups = showReserved ? groupSkills(visible.filter((skill) => skill.status === 'reserved')) : [];
  const visibleCount = activeGroups.reduce((sum, group) => sum + group.items.length, 0) + reservedGroups.reduce((sum, group) => sum + group.items.length, 0);

  return <PageContainer width="wide">
    <PageHeader eyebrow="TASK SKILLS" title="技能库" subtitle="按任务选择经过评审的指令、输入契约与工具范围，并在执行前确认当前环境是否就绪。" actions={<><Button variant="secondary" disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden />刷新技能</Button><Link href="/agents" className="inline-flex min-h-10 items-center gap-2 rounded-full bg-ink-900 px-5 text-xs font-medium text-white hover:bg-ink-800 focus-visible:outline-none focus-visible:shadow-ringClaude">选择 Agent<ArrowRight size={14} aria-hidden /></Link></>} />

    <section className="mb-7 flex flex-col gap-5 border-y border-cream-300 py-5 sm:flex-row sm:items-center sm:justify-between" aria-label="技能目录状态">
      <div className="flex items-start gap-3"><span className="material-inset flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-ink-700"><Blocks size={19} aria-hidden /></span><div><h2 className="text-sm font-semibold text-ink-900">执行准备状态</h2><p className="mt-1 max-w-xl text-xs leading-5 text-ink-500">目录只授予已注册工具；来源链接用于审计，不会下载或执行远程代码。</p></div></div>
      <dl className="grid grid-cols-3 gap-5 text-right sm:min-w-[280px]">
        <div><dt className="text-[11px] text-ink-500">可执行</dt><dd className="mt-1 text-lg font-semibold tabular-nums text-ink-900">{loading || error ? '—' : executableCount}</dd></div>
        <div><dt className="text-[11px] text-ink-500">待验证</dt><dd className="mt-1 text-lg font-semibold tabular-nums text-amber-700">{loading || error ? '—' : attentionCount}</dd></div>
        <div><dt className="text-[11px] text-ink-500">受阻</dt><dd className="mt-1 text-lg font-semibold tabular-nums text-red-700">{loading || error ? '—' : blockedCount}</dd></div>
      </dl>
    </section>

    <div className="mb-6 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
      <div className="relative w-full sm:max-w-sm"><Search size={14} className="pointer-events-none absolute left-3 top-3.5 text-ink-400" aria-hidden /><Input type="search" aria-label="搜索技能名称、描述或分类" placeholder="搜索技能、方法或任务类型" value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" /></div>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-ink-600"><input type="checkbox" checked={showReserved} onChange={(event) => setShowReserved(event.target.checked)} className="h-4 w-4 accent-ink-900" />显示预留位{!loading && !error ? `（${reserved.length}）` : ''}</label>
    </div>

    {loading ? <Card><LoadingRow label="正在读取技能目录…" /></Card> : error ? <LoadError title="技能目录读取失败" message={error} onRetry={() => setRevision((value) => value + 1)} /> : !visibleCount ? <Card className="p-8 text-center"><Search size={25} className="mx-auto text-ink-400" aria-hidden /><h2 className="mt-4 text-base font-semibold text-ink-800">{skills.length ? '没有匹配的技能' : '暂时没有技能'}</h2><p className="mt-2 text-xs leading-6 text-ink-500">{query.trim() ? '试试其他任务词，或清空搜索。' : showReserved ? '目录当前没有可展示的内容。' : '可以查看预留位；预留项需要配置后才能执行。'}</p>{query.trim() && <Button variant="secondary" className="mt-4" onClick={() => setQuery('')}>清空搜索</Button>}</Card> : <div className="space-y-8">
      <SkillGroups groups={activeGroups} />
      {!!reservedGroups.length && <section aria-labelledby="reserved-skills" className="border-t border-cream-300 pt-6"><div className="mb-5"><h2 id="reserved-skills" className="text-base font-semibold text-ink-700">预留技能位</h2><p className="mt-1 text-xs leading-6 text-ink-500">尚无可执行指令。这些位置用于后续扩展，当前不能运行。</p></div><SkillGroups groups={reservedGroups} /></section>}
    </div>}
  </PageContainer>;
}

interface SkillGroup { key: string; category: string; icon: string; items: AgentSkill[] }
function groupSkills(skills: AgentSkill[]): SkillGroup[] {
  const groups = new Map<string, SkillGroup>();
  for (const skill of skills) {
    if (!groups.has(skill.categoryKey)) groups.set(skill.categoryKey, { key: skill.categoryKey, category: skill.category, icon: skill.icon, items: [] });
    groups.get(skill.categoryKey)!.items.push(skill);
  }
  return [...groups.values()];
}

function SkillGroups({ groups }: { groups: SkillGroup[] }) {
  return <div className="space-y-7">{groups.map((group) => <section key={group.key}><div className="mb-3 flex items-center gap-2 text-ink-700"><SkillIcon icon={group.icon} size={16} /><h2 className="text-sm font-semibold">{group.category}</h2><span className="text-[11px] tabular-nums text-ink-400">{group.items.length}</span></div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{group.items.map((skill) => {
    const reserved = skill.status === 'reserved';
    const blocked = skill.readiness.status === 'blocked';
    const chatOnly = !reserved && skill.runMode === 'agent-chat';
    const status = reserved
      ? { label: '待配置', tone: 'neutral' as const, icon: Blocks }
      : blocked
        ? { label: '缺少配置', tone: 'danger' as const, icon: AlertTriangle }
        : chatOnly
          ? { label: 'Agent 对话', tone: 'orange' as const, icon: MessagesSquare }
          : skill.readiness.status === 'attention'
            ? { label: '待验证', tone: 'warn' as const, icon: AlertTriangle }
            : { label: '可直接运行', tone: 'success' as const, icon: CheckCircle2 };
    const issue = skill.readiness.blockers[0] ?? skill.readiness.warnings[0];
    const StatusIcon = status.icon;
    return <Link key={skill.key} href={`/skills/${encodeURIComponent(skill.key)}`} className="block h-full min-w-0 rounded-2xl focus-visible:outline-none focus-visible:shadow-ringClaude"><Card interactive className="flex h-full min-w-0 flex-col p-5"><div className="flex items-center justify-between gap-3"><span className="material-inset flex h-10 w-10 items-center justify-center rounded-xl text-ink-700"><SkillIcon icon={skill.icon} /></span><Chip tone={status.tone}><StatusIcon size={12} aria-hidden />{status.label}</Chip></div><h3 className="mt-4 text-sm font-semibold leading-6 text-ink-900">{skill.name}</h3><p className="mt-2 flex-1 text-xs leading-6 text-ink-500">{skill.description}</p>{issue && !reserved && <p className={`mt-4 text-[11px] leading-5 ${blocked ? 'text-red-700' : 'text-amber-700'}`}>{issue.message}</p>}<div className="mt-4 flex items-center justify-between gap-2 border-t border-cream-200 pt-3 text-[11px] text-ink-600"><span className="flex items-center gap-1.5">{!reserved && skill.hasTools && <Wrench size={12} aria-hidden />}{reserved ? '查看预留内容' : blocked ? '查看并完成配置' : chatOnly ? '查看对话入口' : '查看输入与运行'}</span><ArrowRight size={13} aria-hidden /></div></Card></Link>;
  })}</div></section>)}</div>;
}
