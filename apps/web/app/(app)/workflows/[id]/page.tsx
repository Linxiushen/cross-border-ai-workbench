'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { workflowApi, WorkflowTemplate, WorkflowRunResult } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { Button, LoadingRow, EmptyState } from '@/components/ui/primitives';
import { CanvasSkeleton } from '@/components/skeleton';

// WorkflowCanvas 512 行 + @xyflow/react —— 只在编辑器 detail 路由用,切独立 chunk。
const WorkflowCanvas = dynamic(
  () => import('@/components/workflow/workflow-canvas').then((m) => m.WorkflowCanvas),
  {
    ssr: false,
    loading: () => <CanvasSkeleton label="加载画布…" height={520} />,
  },
);

const TOOL_LABELS: Record<string, string> = {
  product_research: '选品调研',
  image_generate: 'AI 作图',
  listing_generate: 'Listing 生成',
  memory_save: '保存记忆',
  memory_recall: '回忆',
  spawn_subagent: '召唤子助手',
};

export default function WorkflowEditorPage() {
  const { id } = useParams<{ id: string }>();
  const [wf, setWf] = useState<WorkflowTemplate | null>(null);
  const [draft, setDraft] = useState<{ nodes: any[]; edges: any[] } | null>(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [run, setRun] = useState<WorkflowRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    workflowApi
      .get(id)
      .then((w) => { setWf(w); setName(w.name); setDraft(w.graph); })
      .catch((e) => { setLoadError(true); console.error(e); });
  }, [id]);

  const save = async (silent = false) => {
    if (!draft) return;
    setSaving(true);
    try {
      await workflowApi.update(id, { name, graph: draft });
      if (!silent) toast.success('已保存');
    } catch (e) {
      toast.error(friendlyError(e, '保存失败'));
      throw e;
    } finally {
      setSaving(false);
    }
  };

  const execute = async () => {
    if (!wf) return;
    setRunning(true);
    setRun(null);
    try {
      await save(true);
      const data = await workflowApi.execute(id);
      setRun(data);
      const failed = data.steps.filter((s) => s.status === 'failed').length;
      if (failed) toast.error(`执行完成,${failed} 个步骤失败`);
      else toast.success(`执行成功 · ${(data.totalDurationMs / 1000).toFixed(1)}s`);
    } catch (e) {
      toast.error(friendlyError(e, '执行失败'));
    } finally {
      setRunning(false);
    }
  };

  if (loadError) {
    return (
      <main className="px-6 py-12">
        <EmptyState
          icon="🔍"
          title="工作流不存在或加载失败"
          hint="它可能已被删除,或你没有访问权限。"
          action={<Link href="/workflows"><Button variant="secondary">← 返回工作流列表</Button></Link>}
        />
      </main>
    );
  }
  if (!wf || !draft) return <main className="px-6 py-12"><LoadingRow label="加载工作流…" /></main>;

  // 防御:旧/坏数据可能让 draft.nodes 是 null/undefined,默认成空数组而不是崩
  const initialNodes = (draft.nodes ?? []).map((n: any) => ({
    id: n.id,
    data: { tool: n.tool, label: n.label ?? TOOL_LABELS[n.tool] ?? n.tool, input: n.input ?? {} },
    position: n.position ?? { x: 100, y: 100 },
    style: { background: '#FFFFFF', border: '1px solid #E5E0D5', borderRadius: 8, padding: 8, fontSize: 12, minWidth: 140 },
  }));
  const initialEdges = (draft.edges ?? []).map((e: any) => ({
    id: `${e.source}-${e.target}`,
    source: e.source,
    target: e.target,
    animated: true,
    style: { stroke: 'var(--brand-color)' },
  }));

  return (
    <main className="h-full flex flex-col overflow-hidden bg-cream-100">
      {/* 顶部细工具条 */}
      <header className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-cream-400/60 bg-cream-50/80 backdrop-blur shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/workflows" className="text-ink-400 hover:text-ink-900 text-sm flex-shrink-0">← 工作流列表</Link>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="工作流名称"
            className="font-serif text-lg sm:text-xl bg-transparent border-b border-transparent hover:border-cream-400 focus:border-claude-500 focus:outline-none px-1 min-w-0 max-w-full"
          />
        </div>
        <div className="flex gap-2 flex-shrink-0">
          <Button variant="secondary" onClick={() => save()} loading={saving}>保存</Button>
          <Button onClick={execute} loading={running}>{running ? '执行中…' : '▶ 执行'}</Button>
        </div>
      </header>

      {/* 画布铺满剩余空间 —— 无限画布 */}
      <div className="flex-1 min-h-0 relative">
        <WorkflowCanvas initialNodes={initialNodes} initialEdges={initialEdges} onChange={setDraft} />

        {run && (
          <div className="absolute bottom-0 inset-x-0 z-30 max-h-[55%] flex flex-col bg-cream-50/97 backdrop-blur border-t border-cream-400 shadow-[0_-8px_24px_rgba(0,0,0,0.10)] animate-fade-up">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-cream-300 shrink-0">
              <div className="flex items-center gap-2">
                <h2 className="font-serif text-base">执行结果</h2>
                <span className={`px-2 py-0.5 rounded text-xs font-medium ${run.status === 'done' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                  {run.status}
                </span>
                <span className="text-ink-500 text-xs">总耗时 {(run.totalDurationMs / 1000).toFixed(1)}s</span>
              </div>
              <button onClick={() => setRun(null)} aria-label="关闭执行结果" className="text-ink-400 hover:text-ink-700 text-sm leading-none">✕</button>
            </div>
            <div className="overflow-y-auto px-4 py-3 space-y-2">
            {run.steps.map((s) => {
              const ok = s.status === 'done';
              const failed = s.status === 'failed';
              return (
                <div
                  key={s.nodeId}
                  className={`px-3 py-2 rounded-lg text-sm border ${ok ? 'bg-emerald-50 border-emerald-200' : failed ? 'bg-red-50 border-red-200' : 'bg-cream-50 border-cream-300'}`}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-mono text-ink-400 w-8">{s.nodeId}</span>
                    <span className="font-medium text-ink-800 flex-1">{TOOL_LABELS[s.tool] ?? s.tool}</span>
                    {s.durationMs !== undefined && <span className="text-xs text-ink-500">{s.durationMs}ms</span>}
                    <span className={`text-[10px] px-2 py-0.5 rounded ${ok ? 'bg-emerald-200 text-emerald-800' : failed ? 'bg-red-200 text-red-800' : 'bg-cream-300 text-ink-600'}`}>
                      {s.status}
                    </span>
                  </div>
                  {failed && s.error && (
                    <div className="mt-1.5 ml-11 text-xs text-red-700 bg-red-100/60 rounded px-2 py-1 break-words">{s.error}</div>
                  )}
                  {ok && s.output != null && (
                    <details className="mt-1.5 ml-11">
                      <summary className="text-[11px] text-ink-400 cursor-pointer hover:text-ink-600">查看输出</summary>
                      <pre className="mt-1 text-[11px] text-ink-600 bg-cream-100 rounded p-2 overflow-x-auto max-h-40">
                        {typeof s.output === 'string' ? s.output : JSON.stringify(s.output, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
