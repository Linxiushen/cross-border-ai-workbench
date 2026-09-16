'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { workflowEngineApi, fmtDateTime } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/primitives';
import { STEP_STATUS } from '@/lib/workflow-engine-meta';
import {
  StepTimeline,
  type TimelineStep,
} from '@/components/workflow-engine/step-timeline';

/**
 * Workflow Run Replay / Debugger page
 *
 * Two-column layout:
 *   - Left:  StepTimeline — ordered status-colored vertical timeline of every step
 *   - Right: Active-step detail with input / output JSON inspectors, plus actions:
 *              "Re-run from this step" (destructive — confirm dialog)
 *              "Copy as test fixture" (clipboard)
 *
 * Data:
 *   GET /workflow-engine/runs/:id/replay returns { run, workflow, version, steps, fixture }
 *
 * Tokens: cream / ink / claude-orange.
 * Toast: success + friendlyError for failures.
 */

interface RunStatus {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
  inputs: any;
  outputs: any;
  triggeredBy: string;
  id: string;
}

const RUN_STATUS_TONE: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-700',
  running: 'bg-blue-100 text-blue-700 animate-pulse',
  failed: 'bg-red-100 text-red-700',
  queued: 'bg-cream-100 text-ink-500',
  timeout: 'bg-amber-100 text-amber-700',
  canceled: 'bg-ink-100 text-ink-500',
};

function fmtDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

function JsonBlock({
  data,
  label,
  emptyHint,
}: {
  data: any;
  label: string;
  emptyHint?: string;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);
  const isEmpty =
    data == null ||
    (typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === 0);
  const formatted = useMemo(() => {
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);
    }
  }, [data]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      toast.success(`${label} 已复制`);
      setTimeout(() => setCopied(false), 1500);
    } catch (e: any) {
      toast.error('复制失败,请手动选择');
    }
  };

  return (
    <div className="border border-cream-400 rounded-lg overflow-hidden">
      <div className="flex items-center justify-between bg-cream-50 px-3 py-2 border-b border-cream-400">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="text-xs font-semibold text-ink-700 hover:text-ink-900 flex items-center gap-1"
        >
          <span className="text-ink-400">{collapsed ? '▶' : '▼'}</span>
          {label}
          {isEmpty && <span className="text-ink-400 font-normal ml-1">(空)</span>}
        </button>
        {!isEmpty && (
          <button
            type="button"
            onClick={copy}
            className="text-[11px] text-ink-500 hover:text-ink-900 px-2 py-0.5 rounded hover:bg-cream-200"
          >
            {copied ? '✓ 已复制' : '复制'}
          </button>
        )}
      </div>
      {!collapsed && (
        <>
          {isEmpty ? (
            <div className="px-3 py-4 text-xs text-ink-400">
              {emptyHint ?? '无数据'}
            </div>
          ) : (
            <pre className="text-[11px] font-mono bg-white text-ink-700 p-3 overflow-x-auto max-h-[400px] whitespace-pre-wrap break-words">
              {formatted}
            </pre>
          )}
        </>
      )}
    </div>
  );
}

function DebuggerInner() {
  const params = useParams();
  const router = useRouter();
  const runId = params.id as string;

  const [data, setData] = useState<{
    run: RunStatus;
    workflow: { id: string; name: string; description: string | null } | null;
    version: { version: number; definition: any } | null;
    steps: TimelineStep[];
    fixture: any;
    rawSteps: any[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeStepId, setActiveStepId] = useState<string | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [showRawRun, setShowRawRun] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await workflowEngineApi.replay(runId);
      const rawSteps = r.steps.map((s) => ({ ...s }));
      const timelineSteps: TimelineStep[] = r.steps.map((s) => ({
        id: s.id,
        order: s.order,
        nodeId: s.nodeId,
        nodeType: s.nodeType,
        status: s.status,
        attempt: s.attempt,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
        durationMs: s.durationMs,
        errorMessage: s.errorMessage,
      }));
      setData({
        run: r.run,
        workflow: r.workflow,
        version: r.version,
        steps: timelineSteps,
        fixture: r.fixture,
        rawSteps,
      });
      // auto-select the first failed step if any, else the last step
      if (!activeStepId && timelineSteps.length > 0) {
        const failed = timelineSteps.find((s) => s.status === 'failed');
        setActiveStepId(failed?.id ?? timelineSteps[timelineSteps.length - 1].id);
      }
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      setLoading(false);
    }
  }, [runId, activeStepId]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const activeStep = useMemo(() => {
    if (!data || !activeStepId) return null;
    return data.rawSteps.find((s: any) => s.id === activeStepId) ?? null;
  }, [data, activeStepId]);

  const rerunFromActive = useCallback(async () => {
    if (!activeStep || !data) return;
    const confirmed = await confirmDialog({
      title: '从该步骤重跑?',
      body:
        `将以 "${activeStep.nodeId}" 为起点创建一次新的运行,` +
        `上游 ${activeStep.nodeType} 的输出会从原 run 重放。此操作会消耗额度且无法撤销。`,
      confirmText: '确认重跑',
      cancelText: '取消',
      danger: true,
    });
    if (!confirmed) return;
    setRerunning(true);
    try {
      const result = await workflowEngineApi.rerunFromStep(runId, activeStep.id);
      toast.success(
        `已创建新运行 ${result.newRunId.slice(0, 8)} · 复用 ${result.seededCount} 个上游`,
      );
      // navigate to the new run debugger
      router.push(`/workflow-engine/runs/${result.newRunId}`);
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      setRerunning(false);
    }
  }, [activeStep, data, runId, router]);

  const copyFixture = useCallback(async () => {
    if (!activeStep || !data) return;
    // Step-scoped fixture: just this step's contract, easier to drop into a unit test.
    const stepFixture = {
      name: `step-${activeStep.nodeId}-${activeStep.id.slice(0, 8)}`,
      runId: data.run.id,
      workflowId: data.workflow?.id,
      versionId: data.version
        ? `v${data.version.version}`
        : undefined,
      step: {
        nodeId: activeStep.nodeId,
        nodeType: activeStep.nodeType,
        attempt: activeStep.attempt,
        inputs: activeStep.inputs ?? {},
        expectedStatus: activeStep.status,
        expectedOutputs: activeStep.outputs ?? null,
        expectedError: activeStep.errorMessage ?? null,
      },
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(stepFixture, null, 2));
      toast.success('已复制为测试 fixture');
    } catch (e: any) {
      toast.error('复制失败,请手动选择 JSON');
    }
  }, [activeStep, data]);

  const copyFullFixture = useCallback(async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(data.fixture, null, 2));
      toast.success('已复制整 run fixture');
    } catch (e: any) {
      toast.error('复制失败');
    }
  }, [data]);

  if (loading && !data) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1600px] mx-auto">
        <div className="text-sm text-ink-400">加载运行回放…</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1600px] mx-auto">
        <div className="text-sm text-ink-500">运行不存在或无权访问。</div>
        <Link
          href="/workflow-engine"
          className="text-sm text-claude-orange hover:underline mt-2 inline-block"
        >
          ← 返回工作流列表
        </Link>
      </div>
    );
  }

  const tone = RUN_STATUS_TONE[data.run.status] ?? 'bg-cream-100 text-ink-500';

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1600px] mx-auto">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-ink-500 mb-3">
        <Link href="/workflow-engine" className="hover:text-ink-900">
          自动化
        </Link>
        <span>/</span>
        {data.workflow && (
          <>
            <Link
              href={`/workflow-engine/${data.workflow.id}`}
              className="hover:text-ink-900 truncate max-w-[300px]"
            >
              {data.workflow.name}
            </Link>
            <span>/</span>
          </>
        )}
        <span className="text-ink-700">运行 {data.run.id.slice(0, 8)}</span>
      </div>

      {/* Run header */}
      <div className="flex items-start justify-between mb-5 gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-serif font-semibold text-ink-900 flex items-center gap-3">
            运行回放
            <span className={`text-xs px-2 py-0.5 rounded-full ${tone}`}>
              {data.run.status}
            </span>
            {data.version && (
              <span className="text-xs text-ink-500 font-sans font-normal">
                v{data.version.version}
              </span>
            )}
          </h1>
          <div className="mt-1 text-xs text-ink-500 flex items-center gap-4 flex-wrap">
            <span>开始 {fmtDateTime(data.run.startedAt)}</span>
            <span>耗时 {fmtDuration(data.run.durationMs)}</span>
            <span>步骤 {data.steps.length}</span>
            <span>触发 {data.run.triggeredBy.slice(0, 8)}</span>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="ghost" size="sm" onClick={() => load()}>
            ↻ 刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={copyFullFixture}>
            复制整 run fixture
          </Button>
        </div>
      </div>

      {/* Run-level error banner */}
      {data.run.errorMessage && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <div className="font-medium mb-0.5">运行级错误</div>
          <div className="font-mono text-xs whitespace-pre-wrap break-words">
            {data.run.errorMessage}
          </div>
        </div>
      )}

      {/* Two-column body */}
      <div className="grid grid-cols-12 gap-5">
        {/* LEFT — timeline */}
        <aside className="col-span-12 lg:col-span-4 xl:col-span-3">
          <div className="border border-cream-400 rounded-xl bg-white p-3 shadow-soft">
            <div className="flex items-center justify-between mb-2 px-1">
              <h2 className="text-xs font-semibold text-ink-700 uppercase tracking-wide">
                步骤时间线
              </h2>
              <span className="text-[10px] text-ink-400">
                {data.steps.filter((s) => s.status === 'succeeded').length}/
                {data.steps.length} 成功
              </span>
            </div>
            <div className="max-h-[70vh] overflow-y-auto pr-1">
              <StepTimeline
                steps={data.steps}
                activeStepId={activeStepId}
                onSelect={setActiveStepId}
                showGantt
              />
            </div>
            {/* Run-level controls */}
            <div className="mt-3 pt-3 border-t border-cream-300 space-y-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setShowRawRun((v) => !v)}
                className="w-full text-left text-ink-500 hover:text-ink-900 flex items-center gap-1"
              >
                <span className="text-ink-400">{showRawRun ? '▼' : '▶'}</span>
                Run inputs / outputs
              </button>
              {showRawRun && (
                <div className="space-y-2 mt-1">
                  <JsonBlock data={data.run.inputs} label="run.inputs" />
                  <JsonBlock data={data.run.outputs} label="run.outputs" />
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* RIGHT — active step detail */}
        <section className="col-span-12 lg:col-span-8 xl:col-span-9">
          {!activeStep ? (
            <div className="border border-cream-400 rounded-xl bg-white p-8 text-center text-sm text-ink-400">
              选择左侧任意步骤查看输入 / 输出与控制项
            </div>
          ) : (
            <div className="space-y-4">
              {/* Step header card */}
              <div className="border border-cream-400 rounded-xl bg-white p-5 shadow-soft">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-base text-ink-900 font-semibold">
                        {activeStep.nodeId}
                      </span>
                      <span
                        className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded"
                        style={{
                          background: STEP_STATUS[activeStep.status]?.ring + '22',
                          color: STEP_STATUS[activeStep.status]?.ring,
                        }}
                      >
                        {activeStep.nodeType}
                      </span>
                      <span
                        className={`text-xs px-2 py-0.5 rounded ${
                          STEP_STATUS[activeStep.status]?.badge ??
                          'bg-cream-100 text-ink-500'
                        }`}
                      >
                        {STEP_STATUS[activeStep.status]?.label ??
                          activeStep.status}
                      </span>
                      {activeStep.attempt > 1 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                          尝试 #{activeStep.attempt}
                        </span>
                      )}
                    </div>
                    <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                      <div>
                        <div className="text-ink-400">开始</div>
                        <div className="text-ink-700">
                          {activeStep.startedAt
                            ? fmtDateTime(activeStep.startedAt)
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-400">结束</div>
                        <div className="text-ink-700">
                          {activeStep.finishedAt
                            ? fmtDateTime(activeStep.finishedAt)
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-400">耗时</div>
                        <div className="text-ink-700">
                          {fmtDuration(activeStep.durationMs)}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-400">尝试</div>
                        <div className="text-ink-700">
                          #{activeStep.attempt}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2 shrink-0">
                    <Button
                      variant="danger"
                      size="sm"
                      loading={rerunning}
                      onClick={rerunFromActive}
                    >
                      ↻ 从此步骤重跑
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={copyFixture}
                    >
                      复制为测试 fixture
                    </Button>
                  </div>
                </div>
                {activeStep.errorMessage && (
                  <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    <div className="font-medium mb-0.5">错误信息</div>
                    <div className="font-mono whitespace-pre-wrap break-words">
                      {activeStep.errorMessage}
                    </div>
                  </div>
                )}
              </div>

              {/* I/O panels */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <JsonBlock
                  data={activeStep.inputs}
                  label="步骤输入 (inputs)"
                  emptyHint="该步骤未记录输入"
                />
                <JsonBlock
                  data={activeStep.outputs}
                  label="步骤输出 (outputs)"
                  emptyHint={
                    activeStep.status === 'pending'
                      ? '待执行,尚无输出'
                      : activeStep.status === 'skipped'
                      ? '该步骤被跳过'
                      : '尚未产出输出'
                  }
                />
              </div>

              {/* Tips */}
              <div className="text-[11px] text-ink-400 px-1">
                提示:重跑会创建一次新运行(不会修改本次历史);上游节点的输出会按原 run 重放。
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default function WorkflowRunDebuggerPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 text-sm text-ink-400">加载运行回放…</div>
      }
    >
      <DebuggerInner />
    </Suspense>
  );
}
