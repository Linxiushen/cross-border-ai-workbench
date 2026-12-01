'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AlertTriangle, Blocks, Bot, CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react';
import { capabilitiesApi, type AgentCapabilities, type AgentCapabilitySelection } from '@/lib/agent-capabilities-api';
import { requirementLabel } from './skill-labels';

export function AgentCapabilitySelector({ value, onChange, disabled, hasConnection }: {
  value: AgentCapabilitySelection;
  onChange: (selection: AgentCapabilitySelection) => void;
  disabled: boolean;
  hasConnection: boolean;
}) {
  const [data, setData] = useState<AgentCapabilities | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    capabilitiesApi.get(controller.signal).then((result) => { setData(result); setFailed(false); }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [revision]);
  const skills = data?.skills.filter((skill) => skill.status === 'active') ?? [];
  const profile = data?.profiles.find((item) => item.id === value.profileId);
  return <div className="mb-3 border-b border-cream-300 px-1 pb-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Bot size={13} className="text-ink-500" aria-hidden />
      <select aria-label="Agent 分工" value={value.profileId} disabled={disabled || !data} onChange={(event) => onChange({ ...value, profileId: event.target.value })} className="h-8 min-w-0 max-w-full rounded-full border border-white bg-white/80 px-3 text-ink-700 shadow-soft outline-none focus-visible:shadow-ringClaude disabled:opacity-60">
        {!data && <option value="general">{failed ? 'Agent 目录暂不可用' : '读取 Agent 分工…'}</option>}
        {data?.profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {failed && <button type="button" disabled={disabled} aria-label="重新读取 Agent 目录" onClick={() => setRevision((n) => n + 1)} className="rounded-full p-2 text-ink-600 focus-visible:shadow-ringClaude"><RefreshCw size={13} aria-hidden /></button>}
      <Link href="/agents" className="ml-auto inline-flex min-h-8 items-center gap-1 text-ink-500 hover:text-ink-900">能力与技能<Blocks size={12} aria-hidden /></Link>
    </div>
    {profile && <p className="mt-2 leading-5 text-ink-500">{profile.description}</p>}
    {!!skills.length && <details className="mt-2">
      <summary className="w-fit cursor-pointer rounded-full px-1 py-1 text-ink-600 focus-visible:shadow-ringClaude">任务技能 · 已选 {value.skillKeys.length} / 4</summary>
      <div className="mt-2 grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">
        {skills.map((skill) => {
          const selected = value.skillKeys.includes(skill.key);
          const compatible = !profile || skill.toolRequirements.every((requirement) => requirement.anyOf.some((name) => profile.toolNames.includes(name)));
          const blocked = skill.readiness.status === 'blocked' || !compatible;
          const issue = !compatible
            ? `当前分工不包含 ${skill.toolRequirements.map((item) => requirementLabel(item.key)).join('、')}`
            : skill.readiness.blockers[0]?.message ?? skill.readiness.warnings[0]?.message;
          const setupPath = skill.readiness.blockers.find((item) => item.setupPath)?.setupPath;
          const statusLabel = blocked ? '暂不可选' : skill.readiness.status === 'attention' ? '待验证' : '已就绪';
          return <div key={skill.key} className={`min-w-0 rounded-xl border p-3 ${blocked ? 'border-cream-300 bg-cream-100/80' : 'border-white bg-white/70'}`}>
            <label className={`flex min-w-0 items-start gap-2 text-ink-700 ${blocked && !selected ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-ink-900" checked={selected} disabled={disabled || (!selected && (value.skillKeys.length >= 4 || blocked))} onChange={(event) => {
                const skillKeys = event.target.checked ? [...value.skillKeys, skill.key] : value.skillKeys.filter((key) => key !== skill.key);
                const profileId = event.target.checked && value.profileId === 'general' && value.skillKeys.length === 0 ? skill.defaultProfileId : value.profileId;
                onChange({ profileId, skillKeys });
              }} />
              <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="font-medium">{skill.name}</span><span className={`inline-flex shrink-0 items-center gap-1 text-[10px] ${blocked ? 'text-red-700' : skill.readiness.status === 'attention' ? 'text-amber-700' : 'text-emerald-700'}`}>{blocked || skill.readiness.status === 'attention' ? <AlertTriangle size={10} aria-hidden /> : <CheckCircle2 size={10} aria-hidden />}{statusLabel}</span></span><span className="mt-1 block text-[11px] leading-5 text-ink-500">{skill.description}</span>{issue && <span className={`mt-1 block text-[11px] leading-5 ${blocked ? 'text-red-700' : 'text-amber-700'}`}>{issue}</span>}</span>
            </label>
            {blocked && setupPath && <Link href={setupPath} className="mt-2 inline-flex min-h-7 items-center gap-1 pl-6 text-[11px] text-ink-600 underline">完成配置<ExternalLink size={10} aria-hidden /></Link>}
          </div>;
        })}
      </div>
    </details>}
    {!hasConnection && (value.profileId !== 'general' || value.skillKeys.length > 0) && <p role="status" className="mt-2 leading-5 text-amber-700">为专业 Agent 或技能选择一个模型连接后，即可开始任务。</p>}
  </div>;
}
