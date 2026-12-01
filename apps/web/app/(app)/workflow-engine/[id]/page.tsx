'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { workflowEngineApi, fmtDateTime, type WfValidationResult } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { createLatestTaskRunner } from '@/lib/latest-request';
import type { EngineDefinition, NodeIssues } from '@/components/workflow/engine-builder';
import { STEP_STATUS } from '@/lib/workflow-engine-meta';
import { CanvasSkeleton } from '@/components/skeleton';
import { PresenceAvatars } from '@/components/presence-avatars';
import { useIsMobile } from '@/lib/use-media-query';
import { SkeletonText } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';

// EngineBuilder 体量大(@xyflow/react + 27 节点 catalog),仅在 detail 路由用,
// 用 next/dynamic 切到独立 chunk,SSR 关闭(react-flow 依赖 window)。
//
// Stream C 升级:把渲染层切到 WorkflowCanvasV2(经 CanvasV2Adapter 适配 EngineDefinition),
// 拿到:NodePalette(43 类节点 + 搜索 + 拖入)/ ExpressionEditor(高亮+补全) /
//      NodeConfigPanel(多 tab) / Minimap / undo-redo / 全套键盘快捷键.
const EngineBuilder = dynamic(
  () => import('@/components/workflow-engine/canvas/canvas-v2-adapter').then((m) => m.CanvasV2Adapter),
  {
    ssr: false,
    loading: () => <CanvasSkeleton label="加载工作流引擎…" height={600} />,
  },
);

const STEP_STATUS_COLOR: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-700', failed: 'bg-red-100 text-red-700',
  running: 'bg-blue-100 text-blue-700 animate-pulse', pending: 'bg-cream-100 text-ink-500',
  skipped: 'bg-ink-100 text-ink-400', retrying: 'bg-amber-100 text-amber-700',
};

/** 把 /validate 结果按 nodeId 归并成节点级问题(供 builder 高亮) */
function toIssuesByNode(v: WfValidationResult | null): Record<string, NodeIssues> {
  const m: Record<string, NodeIssues> = {};
  if (!v) return m;
  const ensure = (id: string) => (m[id] ??= { errors: [], warnings: [], missing: [] });
  for (const e of v.errors) {
    if (!e.nodeId) continue;
    ensure(e.nodeId).errors.push(e.message);
    if (e.code === 'missing_param') {
      const field = e.message.match(/参数 '([^']+)'/)?.[1];
      if (field) ensure(e.nodeId).missing.push(field);
    }
  }
  for (const w of v.warnings) if (w.nodeId) ensure(w.nodeId).warnings.push(w.message);
  return m;
}

export default function WorkflowDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const isMobile = useIsMobile();
  const [wf, setWf] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [activeRun, setActiveRun] = useState<any>(null);
  const [showRuns, setShowRuns] = useState(false);
  const [running, setRunning] = useState(false);
  const [catalog, setCatalog] = useState<any[]>([]);

  // 编辑态
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EngineDefinition | null>(null);
  const [validation, setValidation] = useState<WfValidationResult | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const validationRunner = useMemo(
    () => createLatestTaskRunner<EngineDefinition, WfValidationResult>(
      (definition, signal) => workflowEngineApi.validate(definition, { signal }),
      setValidation,
    ),
    [],
  );

  const load = useCallback(() => {
    workflowEngineApi.get(id).then(setWf).catch(() => {});
    workflowEngineApi.listRuns(id, 20).then(setRuns).catch(() => {});
    workflowEngineApi.actions().then(setCatalog).catch(() => {});
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const committed: EngineDefinition | undefined = useMemo(() => {
    return wf?.versions?.find((v: any) => v.version === wf.activeVersion)?.definition ?? wf?.versions?.[0]?.definition;
  }, [wf]);

  useEffect(() => () => validationRunner.cancel(), [id, validationRunner]);

  const startEdit = () => {
    const base = committed ?? { nodes: [], edges: [] };
    setDraft(JSON.parse(JSON.stringify(base)));
    setValidation(null);
    setEditing(true);
    setActiveRun(null);
    void validationRunner.run(base);
  };
  const cancelEdit = () => {
    if (savingRef.current) return;
    validationRunner.cancel();
    setEditing(false);
    setDraft(null);
    setValidation(null);
  };

  const onDraftChange = useCallback((def: EngineDefinition) => {
    if (savingRef.current) return;
    setDraft(def);
    setValidation(null);
    validationRunner.schedule(def, 450);
  }, [validationRunner]);

  const save = async () => {
    if (!draft || savingRef.current) return;
    const snapshot = draft;
    savingRef.current = true;
    setSaving(true);
    setValidation(null);
    try {
      const outcome = await validationRunner.run(snapshot);
      if (outcome.status === 'stale') return;
      if (outcome.status === 'failed') {
        toast.error(`校验失败: ${friendlyError(outcome.error)}`);
        return;
      }
      if (!outcome.value.ok) {
        toast.error('还有错误,请先修复再保存');
        return;
      }
      await workflowEngineApi.updateDef(id, snapshot);
      toast.success('已保存新版本');
      validationRunner.cancel();
      setEditing(false); setDraft(null); setValidation(null);
      load();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const runNow = async () => {
    setRunning(true);
    try {
      const r = await workflowEngineApi.run(id, {});
      const full = await workflowEngineApi.getRun(r.runId);
      setActiveRun(full);
      load();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setRunning(false); }
  };

  const activate = async () => { if (wf) { await workflowEngineApi.activate(id, wf.activeVersion); load(); } };
  const viewRun = async (runId: string) => { setActiveRun(await workflowEngineApi.getRun(runId)); setEditing(false); setShowRuns(true); };

  // 运行状态 → nodeId 着色
  const runStatus = useMemo(() => {
    const m: Record<string, string> = {};
    (activeRun?.steps ?? []).forEach((s: any) => { m[s.nodeId] = s.status; });
    return m;
  }, [activeRun]);
  const issuesByNode = useMemo(() => toIssuesByNode(editing ? validation : null), [editing, validation]);

  if (!wf) return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1400px] mx-auto space-y-4">
      <SkeletonText lines={2} />
      <CanvasSkeleton label="加载工作流…" height={520} />
    </div>
  );
  const shown = editing ? (draft ?? { nodes: [], edges: [] }) : (committed ?? { nodes: [], edges: [] });
  const errCount = validation?.errors.length ?? 0;
  const warnCount = validation?.warnings.length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-cream-100 p-2 sm:p-3">
      {/* 顶部细工具条 */}
      <header className="material-card z-10 flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-3 rounded-[20px] px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <button onClick={() => router.push('/workflow-engine')} className="text-sm text-ink-500 hover:text-ink-900 flex-shrink-0">← 返回</button>
          <h1 className="text-base sm:text-lg font-semibold flex items-center gap-2 min-w-0">
            <span className="truncate">{wf.name}</span>
            <span className="tone-mint shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium text-ink-600">{wf.status}</span>
          </h1>
          {wf.description && <p className="hidden lg:block text-sm text-ink-500 truncate max-w-xs">{wf.description}</p>}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <PresenceAvatars resourceType="workflow" resourceId={id} />
          {!editing && (
            <button onClick={() => setShowRuns((v) => !v)} className="rounded-full border border-cream-400 px-3 py-2 text-xs text-ink-600 hover:bg-cream-50">
              运行历史{runs.length ? ` (${runs.length})` : ''}
            </button>
          )}
          {/* 编辑/保存按钮在桌面端展示;移动端只读 */}
          <div className="hidden md:flex gap-2">
            {editing ? (
              <>
                <button onClick={cancelEdit} disabled={saving} className="rounded-full border border-cream-400 px-4 py-2 text-xs hover:bg-cream-50 disabled:opacity-50">取消</button>
                <button onClick={save} disabled={saving || errCount > 0} className="material-button rounded-full bg-ink-900 px-5 py-2 text-xs font-medium text-white disabled:opacity-50">{saving ? '保存中…' : '保存'}</button>
              </>
            ) : (
              <>
                <button onClick={startEdit} className="rounded-full border border-cream-400 px-4 py-2 text-xs hover:bg-cream-50">✎ 编辑</button>
                {wf.status !== 'active' && <button onClick={activate} className="rounded-full border border-cream-400 px-4 py-2 text-xs hover:bg-cream-50">激活</button>}
                <button onClick={runNow} disabled={running} className="material-button rounded-full bg-ink-900 px-5 py-2 text-xs font-medium text-white disabled:opacity-50">{running ? '运行中…' : '▶ 立即运行'}</button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* 细横幅:移动端只读提示 */}
      <div className="shrink-0 md:hidden">
        <div className="tone-lavender rounded-2xl px-4 py-3 text-xs text-ink-700">
          <strong className="font-semibold text-ink-800">在桌面端打开以编辑</strong>
          <span className="ml-2 text-ink-500">移动端为只读预览,可缩放/平移查看 DAG.</span>
        </div>
      </div>

      {/* 校验汇总条(编辑时) */}
      {editing && validation && (
        <div className={`mx-4 mt-2 shrink-0 rounded-lg px-3 py-2 text-sm flex items-center gap-3 ${errCount > 0 ? 'bg-red-50 text-red-700' : warnCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
          {errCount > 0 ? <span>✕ {errCount} 个错误{warnCount > 0 ? `,${warnCount} 个警告` : ''} —— 修复错误后才能保存</span>
            : warnCount > 0 ? <span>⚠ {warnCount} 个警告(可保存)</span>
            : <span>✓ 校验通过</span>}
          {(validation.errors[0] || validation.warnings[0]) && (
            <span className="text-xs opacity-80 truncate">最近:{(validation.errors[0] ?? validation.warnings[0]).message}</span>
          )}
        </div>
      )}

      {/* 运行状态图例(查看某 run 时) */}
      {!editing && activeRun && (
        <div className="mx-4 mt-2 shrink-0 flex items-center gap-3 text-xs text-ink-500 flex-wrap">
          <span>运行 {activeRun.id.slice(0, 8)}:</span>
          {['succeeded', 'failed', 'running', 'skipped', 'retrying'].filter((k) => Object.values(runStatus).includes(k)).map((k) => (
            <span key={k} className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: STEP_STATUS[k]?.ring }} />{STEP_STATUS[k]?.label}
            </span>
          ))}
        </div>
      )}

      {/* 画布铺满剩余空间 —— 无限画布 */}
      <div className="relative min-h-0 flex-1 [&>div]:p-0">
        <EngineBuilder
          key={`${id}-${editing ? 'edit' : 'view'}-${isMobile ? 'm' : 'd'}-${activeRun?.id ?? wf.activeVersion}`}
          catalog={catalog}
          definition={shown}
          readOnly={!editing || isMobile || saving}
          onChange={editing && !isMobile && !saving ? onDraftChange : undefined}
          runStatus={editing ? undefined : runStatus}
          issuesByNode={issuesByNode}
          validation={editing ? validation : null}
          saving={saving}
          onSave={save}
          onCancel={cancelEdit}
          mobileViewer={isMobile}
        />

        {/* run 历史 + step 明细 —— 浮层底部抽屉 */}
        {!editing && showRuns && (
          <div className="absolute bottom-0 inset-x-0 z-30 max-h-[60%] flex flex-col bg-cream-50/97 backdrop-blur border-t border-cream-400 shadow-[0_-8px_24px_rgba(0,0,0,0.10)] animate-fade-up">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-cream-300 shrink-0">
              <h2 className="font-serif text-base">运行历史 & 步骤明细</h2>
              <button onClick={() => setShowRuns(false)} aria-label="关闭" className="text-ink-400 hover:text-ink-700 text-sm leading-none">✕</button>
            </div>
            <div className="overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="col-span-1">
                <h3 className="text-sm font-semibold mb-3">运行历史</h3>
                <div className="space-y-1.5">
                  {runs.length === 0 ? (
                    <EmptyState variant="compact" title="尚无运行" description="点击右上角立即运行" />
                  ) : runs.map((r) => (
                    <button key={r.id} onClick={() => viewRun(r.id)} className={`w-full text-left border rounded p-2 text-xs ${activeRun?.id === r.id ? 'border-claude-orange bg-cream-50' : 'border-ink-100 hover:bg-cream-50'}`}>
                      <div className="flex items-center justify-between">
                        <span className={`px-1.5 py-0.5 rounded ${STEP_STATUS_COLOR[r.status] ?? ''}`}>{r.status}</span>
                        <span className="text-ink-400">{r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)}s` : ''}</span>
                      </div>
                      <div className="text-ink-500 mt-0.5">{fmtDateTime(r.createdAt)}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div className="col-span-2">
                <h3 className="text-sm font-semibold mb-3">步骤明细</h3>
                {!activeRun ? <div className="text-sm text-ink-400">选择左侧一次运行查看步骤</div> : (
                  <>
                    {activeRun.errorMessage && <div className="text-sm text-red-600 mb-2 bg-red-50 p-2 rounded">{activeRun.errorMessage}</div>}
                    <div className="space-y-1.5">
                      {(activeRun.steps ?? []).map((s: any) => (
                        <div key={s.id} className="border border-ink-100 rounded p-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs">{s.nodeId}</span>
                              <span className="text-xs text-ink-500">{s.nodeType}</span>
                              <span className={`text-xs px-1.5 py-0.5 rounded ${STEP_STATUS_COLOR[s.status] ?? ''}`}>{s.status}</span>
                              {s.attempt > 1 && <span className="text-xs text-amber-600">尝试 #{s.attempt}</span>}
                            </div>
                            <span className="text-xs text-ink-400">{s.durationMs != null ? `${s.durationMs}ms` : ''}</span>
                          </div>
                          {s.errorMessage && <div className="text-xs text-red-600 mt-1">{s.errorMessage}</div>}
                          {s.outputs && <pre className="text-[11px] font-mono bg-ink-50 text-ink-700 p-2 rounded mt-2 overflow-x-auto max-h-32">{JSON.stringify(s.outputs, null, 2)}</pre>}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
