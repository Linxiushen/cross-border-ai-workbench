'use client';

/**
 * 技能详情 + 运行。预留位会显示「待配置」并禁用运行；可用技能可输入内容并运行，渲染 Markdown 结果。
 */

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { api, ApiError, type SkillSummary, type SkillRunResult } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { Button, Card, Skeleton, EmptyState } from '@/components/ui/primitives';
import { MarkdownContent } from '@/components/agent/markdown-content';

export default function SkillDetailPage() {
  return (
    <Suspense fallback={<div className="max-w-3xl mx-auto px-4 md:px-8 py-8"><Skeleton className="h-40 w-full" /></div>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const params = useParams();
  const key = String(params.key);
  const [skill, setSkill] = useState<SkillSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SkillRunResult | null>(null);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        setSkill(await api.skillGet(key));
      } catch {
        setSkill(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [key]);

  const run = useCallback(async () => {
    setRunning(true);
    setResult(null);
    try {
      const r = await api.skillRun(key, input);
      setResult(r);
      if (r.reserved) toast.info('该技能位尚未配置');
      else if (!r.ran) toast.error(r.message ?? '运行失败');
    } catch (e) {
      toast.error(`运行失败: ${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  }, [key, input]);

  if (loading) {
    return <div className="max-w-3xl mx-auto px-4 md:px-8 py-8 space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-32 w-full" /></div>;
  }
  if (!skill) {
    return (
      <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
        <Card className="p-2"><EmptyState icon="🚫" title="技能不存在" action={<Link href="/skills"><Button variant="secondary">返回技能库</Button></Link>} /></Card>
      </div>
    );
  }

  const reserved = skill.status === 'reserved';

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
      <Link href="/skills" className="text-xs text-ink-400 hover:text-claude-600">← 技能库</Link>
      <div className="flex items-start gap-3 mt-2 mb-1">
        <span className="text-3xl" aria-hidden>{skill.icon}</span>
        <div>
          <h1 className="font-serif text-2xl text-ink-900">{skill.name}</h1>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-xs px-2 py-0.5 rounded-full border border-cream-400 bg-white text-ink-500">{skill.category}</span>
            <span className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${reserved ? 'bg-cream-200 text-ink-500 border-cream-400' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
              {reserved ? '预留位' : '可用'}
            </span>
            {skill.hasTools && <span className="text-[11px] text-claude-600">🛠 可调用工具</span>}
          </div>
        </div>
      </div>
      <p className="text-sm text-ink-500 mb-5">{skill.description}</p>

      {reserved ? (
        <Card className="p-2">
          <EmptyState
            icon="🧩"
            title="该技能位已预留，待配置"
            hint="工程与运行链路已就绪。填入技能内容（指令 + 可选工具）后，这里即可直接运行。"
          />
        </Card>
      ) : (
        <Card className="p-5">
          <label className="block text-xs font-medium text-ink-600 mb-1.5">输入</label>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={skill.inputHint || '输入要处理的内容…'}
            rows={6}
            className="w-full px-3 py-2 text-sm bg-cream-50 border border-cream-400 rounded-lg focus:outline-none focus:border-claude-500 focus:bg-white focus:shadow-ringClaude resize-y"
          />
          <div className="flex justify-end mt-3">
            <Button onClick={run} loading={running}>运行技能</Button>
          </div>
        </Card>
      )}

      {result && result.ran && (
        <Card className="p-5 mt-5">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-serif text-lg text-ink-900">结果</h3>
            <span className="text-[11px] text-ink-400">
              {result.model} · {result.toolCalls ? `${result.toolCalls} 次工具 · ` : ''}{result.durationMs ? `${(result.durationMs / 1000).toFixed(1)}s` : ''}
            </span>
          </div>
          <div className="prose-sm">
            <MarkdownContent text={result.output ?? ''} />
          </div>
        </Card>
      )}
      {result && !result.ran && result.message && (
        <div className="mt-4 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{result.message}</div>
      )}
    </div>
  );
}
