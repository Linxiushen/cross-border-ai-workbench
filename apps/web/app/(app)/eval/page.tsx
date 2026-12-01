'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { GatewaySelector, type GatewaySelection } from '@/components/agent/gateway-selector';
import { toast } from '@/components/ui/toast';
import { getToken, request } from '@/lib/api';
import { mergeEvalRunSnapshot, mergeEvalRunUpdates, type EvalRunLike } from '@/lib/eval-run-state';
import { createLatestRequestGuard, isAbortError } from '@/lib/latest-request';
import { createPollLoop } from '@/lib/poll-loop';

/**
 * /eval — Datasets 看板 (Promptfoo/Braintrust-grade polish)
 *
 * 设计同 /settings/integrations：cream 背景 + claude-orange 强调色 + 卡片栅格。
 * 新增能力：
 *   - 每个 Case 点击进入 slide-over 抽屉：golden vs actual diff、scorer 明细、键盘 ↑↓ 切 case
 *   - Compare 模式：选 baseline+latest run，标红回归 / 标绿改进
 *   - 回归告警 Banner：分数下滑 ≥ 5% 时高亮整张卡片
 *   - Live polling：检测到 status=running 的 run，每 2s 拉一次直到收敛
 *   - Export JSON / CSV
 *   - Scorer tooltip：解释 expectedTools / mustContain / mustNotContain / rubric 评分逻辑
 *   - Empty state 提供「Seed sample dataset」CTA
 */

type EvalCase = {
  id: string;
  prompt: string;
  expectedTools?: string[];
  mustContain?: string[];
  mustNotContain?: string[];
  rubric?: string;
};

type Dataset = {
  id: string;
  name: string;
  description?: string | null;
  cases: EvalCase[];
  isPublic: boolean;
  createdAt: string;
};

type CaseResult = {
  caseId: string;
  passed: boolean;
  score: number;
  toolsCalled: string[];
  output: string;
  failures: string[];
  durationMs: number;
};

type RunRecord = EvalRunLike & {
  datasetId: string;
  totalCases: number;
  passed: number;
  failed: number;
  avgScore: number | null;
  results: CaseResult[] | null;
  startedAt: string;
  finishedAt: string | null;
  dataset?: { name: string } | null;
};

type Report = {
  totalCases: number;
  passed: number;
  failed: number;
  avgScore: number;
  details: CaseResult[];
};

export default function EvalPage() {
  const t = useTranslations('eval');
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAll, setBusyAll] = useState(false);
  const [busyOne, setBusyOne] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [gatewaySelection, setGatewaySelection] = useState<GatewaySelection>({});
  const loadGuardRef = useRef(createLatestRequestGuard());
  const runControllersRef = useRef(new Set<AbortController>());

  // Drawer state — selected case for drill-down
  const [drawer, setDrawer] = useState<{ dsId: string; caseIndex: number } | null>(null);

  // Compare mode state — per-dataset baseline-vs-latest toggle
  const [compareDsId, setCompareDsId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const guard = loadGuardRef.current;
    const ticket = guard.begin();
    setLoading(true);
    try {
      const [ds, rs] = await Promise.all([
        request<Dataset[]>('/eval/datasets', { signal: ticket.signal }),
        request<RunRecord[]>('/eval/runs', { signal: ticket.signal }),
      ]);
      if (!guard.isCurrent(ticket)) return;
      setDatasets(ds);
      setRuns((current) => mergeEvalRunSnapshot(current, rs));
    } catch (error) {
      if (guard.isCurrent(ticket) && !isAbortError(error)) {
        toast.error(`${t('loadFailed')}: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    } finally {
      const isCurrent = guard.isCurrent(ticket);
      guard.finish(ticket);
      if (isCurrent) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!getToken()) {
      setLoading(false);
      return;
    }
    void load();
    return () => loadGuardRef.current.cancel();
  }, [load]);

  useEffect(() => () => {
    for (const controller of runControllersRef.current) controller.abort();
    runControllersRef.current.clear();
  }, []);

  const runningRunKey = useMemo(
    () => JSON.stringify(runs.filter((run) => run.status === 'running').map((run) => run.id).sort()),
    [runs],
  );

  // Live-poll running IDs with a recursive loop so a slow tick cannot overlap the next one.
  useEffect(() => {
    const runningIds = JSON.parse(runningRunKey) as string[];
    if (runningIds.length === 0) return;
    const controller = new AbortController();
    const loop = createPollLoop(async () => {
      const settled = await Promise.allSettled(
        runningIds.map((id) => request<RunRecord>(`/eval/runs/${id}`, { signal: controller.signal })),
      );
      if (controller.signal.aborted) return;
      const updated = settled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      if (updated.length > 0) setRuns((current) => mergeEvalRunUpdates(current, updated));
    }, 2_000);
    loop.start();
    return () => {
      loop.stop();
      controller.abort();
    };
  }, [runningRunKey]);

  // 每个 dataset 的最近一次 run（按 startedAt 降序自动来自后端）
  const latestRunByDataset = useMemo(() => {
    const m = new Map<string, RunRecord>();
    for (const r of runs) if (!m.has(r.datasetId)) m.set(r.datasetId, r);
    return m;
  }, [runs]);

  // 每个 dataset 倒数第二次 done run，作为 baseline
  const baselineByDataset = useMemo(() => {
    const seen = new Map<string, number>();
    const m = new Map<string, RunRecord>();
    for (const r of runs) {
      if (r.status !== 'done') continue;
      const seenCount = seen.get(r.datasetId) ?? 0;
      seen.set(r.datasetId, seenCount + 1);
      if (seenCount === 1) m.set(r.datasetId, r); // second-most-recent
    }
    return m;
  }, [runs]);

  const runOne = useCallback(
    async (ds: Dataset) => {
      const connectionId = gatewaySelection.connectionId?.trim();
      if (!connectionId) {
        toast.error('请先选择模型连接');
        return;
      }
      const modelId = gatewaySelection.modelId?.trim();
      const controller = new AbortController();
      runControllersRef.current.add(controller);
      setBusyOne((b) => ({ ...b, [ds.id]: true }));
      try {
        const rep = await request<Report>('/eval/run', {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({ datasetId: ds.id, connectionId, ...(modelId ? { modelId } : {}) }),
        });
        toast.success(`${ds.name} · ${rep.passed}/${rep.totalCases} ${t('passed')}`);
        await load();
      } catch (error) {
        if (!isAbortError(error)) {
          toast.error(`${ds.name} ${t('runFailed')}: ${error instanceof Error ? error.message : 'unknown'}`);
        }
      } finally {
        runControllersRef.current.delete(controller);
        setBusyOne((b) => ({ ...b, [ds.id]: false }));
      }
    },
    [gatewaySelection.connectionId, gatewaySelection.modelId, load, t],
  );

  const runAll = useCallback(async () => {
    if (datasets.length === 0) return;
    const connectionId = gatewaySelection.connectionId?.trim();
    if (!connectionId) {
      toast.error('请先选择模型连接');
      return;
    }
    const modelId = gatewaySelection.modelId?.trim();
    const controller = new AbortController();
    runControllersRef.current.add(controller);
    setBusyAll(true);
    let okCount = 0;
    try {
      for (const ds of datasets) {
        try {
          await request<Report>('/eval/run', {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify({ datasetId: ds.id, connectionId, ...(modelId ? { modelId } : {}) }),
          });
          okCount++;
        } catch (error) {
          if (controller.signal.aborted || isAbortError(error)) break;
          /* 个别失败继续跑 */
        }
      }
    } finally {
      runControllersRef.current.delete(controller);
      setBusyAll(false);
    }
    if (controller.signal.aborted) return;
    toast.success(`${t('runAllDone')} · ${okCount}/${datasets.length}`);
    await load();
  }, [datasets, gatewaySelection.connectionId, gatewaySelection.modelId, load, t]);

  const runningMutation = busyAll || Object.values(busyOne).some(Boolean);
  const hasConnection = Boolean(gatewaySelection.connectionId?.trim());

  const totalCases = useMemo(
    () => datasets.reduce((s, d) => s + (d.cases?.length ?? 0), 0),
    [datasets],
  );

  const downloadFile = useCallback((name: string, body: string, mime: string) => {
    const blob = new Blob([body], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const exportJson = useCallback(
    (ds: Dataset, run: RunRecord | undefined) => {
      if (!run) return;
      downloadFile(`eval-${ds.name}-${run.id.slice(0, 8)}.json`, JSON.stringify(run, null, 2), 'application/json');
    },
    [downloadFile],
  );

  const exportCsv = useCallback(
    (ds: Dataset, run: RunRecord | undefined) => {
      if (!run || !run.results) return;
      const rows = [
        ['caseId', 'passed', 'score', 'durationMs', 'toolsCalled', 'failures', 'output'],
        ...run.results.map((r) => [
          r.caseId,
          String(r.passed),
          String(r.score),
          String(r.durationMs),
          (r.toolsCalled ?? []).join('|'),
          (r.failures ?? []).join('|'),
          (r.output ?? '').replace(/\n/g, ' ').replace(/"/g, '""'),
        ]),
      ];
      const csv = rows.map((row) => row.map((v) => `"${v}"`).join(',')).join('\n');
      downloadFile(`eval-${ds.name}-${run.id.slice(0, 8)}.csv`, csv, 'text/csv');
    },
    [downloadFile],
  );

  // Drawer keyboard nav: ↑/↓ between cases, Esc to close.
  useEffect(() => {
    if (!drawer) return;
    const ds = datasets.find((d) => d.id === drawer.dsId);
    if (!ds) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawer(null);
      } else if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        setDrawer((d) => (d ? { ...d, caseIndex: Math.min(ds.cases.length - 1, d.caseIndex + 1) } : d));
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        setDrawer((d) => (d ? { ...d, caseIndex: Math.max(0, d.caseIndex - 1) } : d));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, datasets]);

  const drawerData = useMemo(() => {
    if (!drawer) return null;
    const ds = datasets.find((d) => d.id === drawer.dsId);
    if (!ds) return null;
    const c = ds.cases[drawer.caseIndex];
    if (!c) return null;
    const latest = latestRunByDataset.get(ds.id);
    const result = latest?.results?.find((r) => r.caseId === c.id);
    return { ds, c, result, latest };
  }, [drawer, datasets, latestRunByDataset]);

  return (
    <main className="px-6 sm:px-10 py-12 max-w-6xl mx-auto">
      {/* header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
            Eval
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">{t('title')}</h1>
          <p className="text-ink-500 mt-2 text-sm leading-relaxed">{t('subtitle')}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-ink-500">
            <Stat label={t('datasets')} value={datasets.length} />
            <span className="text-ink-300">·</span>
            <Stat label={t('totalCases')} value={totalCases} />
            <span className="text-ink-300">·</span>
            <Stat label={t('runs')} value={runs.length} />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ScorerLegend />
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="px-3 py-2 bg-white border border-cream-400 hover:border-ink-300 text-ink-700 text-xs rounded-lg disabled:opacity-50"
          >
            {loading ? t('loading') : t('refresh')}
          </button>
          <button
            type="button"
            onClick={runAll}
            disabled={runningMutation || !hasConnection || datasets.length === 0}
            className="px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
          >
            {busyAll ? t('runningAll') : t('runAll')} →
          </button>
        </div>
      </div>

      <div className="mb-6 border-y border-cream-300 py-3">
        <GatewaySelector
          value={gatewaySelection}
          onChange={setGatewaySelection}
          disabled={runningMutation}
          requireConnection
          modelOptional
        />
      </div>

      {/* empty */}
      {!loading && datasets.length === 0 && (
        <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center">
          <div className="text-4xl mb-3" aria-hidden>
            ⌕
          </div>
          <div className="font-serif text-lg text-ink-900 mb-1">{t('emptyTitle')}</div>
          <div className="text-sm text-ink-500 mb-5 max-w-md mx-auto">{t('emptyHint')}</div>
          <div className="inline-flex items-center gap-2 text-[11px] font-mono text-ink-700 bg-cream-100 border border-cream-400 rounded px-3 py-2">
            pnpm --filter @linkfox/api exec tsx prisma/seed-eval-cases.ts
          </div>
        </div>
      )}

      {/* grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {datasets.map((ds) => {
          const latest = latestRunByDataset.get(ds.id);
          const baseline = baselineByDataset.get(ds.id);
          const open = !!expanded[ds.id];
          const delta =
            latest?.avgScore != null && baseline?.avgScore != null
              ? latest.avgScore - baseline.avgScore
              : null;
          const regressed = delta != null && delta <= -0.05;
          const improved = delta != null && delta >= 0.05;
          const passRate =
            latest && latest.totalCases > 0 ? latest.passed / latest.totalCases : null;

          return (
            <article
              key={ds.id}
              className={[
                'group relative bg-white border rounded-2xl p-5 flex flex-col min-h-[228px] transition-all duration-200 hover:shadow-lift hover:-translate-y-0.5',
                regressed ? 'border-amber-300 hover:border-amber-400' : 'border-cream-400 hover:border-ink-200',
              ].join(' ')}
            >
              {/* regression banner */}
              {regressed && (
                <div className="mb-3 -mt-1 flex items-center gap-2 text-[10px] uppercase tracking-eyebrow font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                  <span aria-hidden>▼</span>
                  {t('regressionBadge')} {(delta! * 100).toFixed(0)}%
                </div>
              )}
              {improved && !regressed && (
                <div className="mb-3 -mt-1 flex items-center gap-2 text-[10px] uppercase tracking-eyebrow font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-1">
                  <span aria-hidden>▲</span>
                  {t('improvedBadge')} +{(delta! * 100).toFixed(0)}%
                </div>
              )}

              {/* top row */}
              <div className="flex items-start justify-between mb-4">
                <div
                  className="w-11 h-11 rounded-lg flex items-center justify-center font-serif text-base text-white shadow-soft"
                  style={{ backgroundColor: '#9383BC' }}
                  aria-hidden
                >
                  {ds.name.slice(0, 2).toUpperCase()}
                </div>
                <ScoreBadge run={latest} />
              </div>

              {/* title + desc */}
              <div className="mb-4 flex-1">
                <h3 className="font-serif text-base text-ink-900 mb-1 tracking-tightish">
                  {ds.name}
                </h3>
                <p className="text-xs text-ink-500 leading-relaxed line-clamp-2">
                  {ds.description ?? `${ds.cases?.length ?? 0} cases`}
                </p>
              </div>

              {/* pass-rate progress bar */}
              {passRate != null && (
                <div className="mb-3" aria-label={`pass-rate ${(passRate * 100).toFixed(0)}%`}>
                  <div className="h-1.5 w-full bg-cream-200 rounded-full overflow-hidden">
                    <div
                      className={[
                        'h-full transition-all duration-500',
                        passRate >= 0.9 ? 'bg-emerald-500' : passRate >= 0.6 ? 'bg-claude-orange' : 'bg-amber-500',
                      ].join(' ')}
                      style={{ width: `${(passRate * 100).toFixed(0)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* pass/fail row */}
              <div className="mb-3 grid grid-cols-3 gap-2 text-center">
                <Mini label={t('cases')} value={String(ds.cases?.length ?? 0)} />
                <Mini
                  label={t('passShort')}
                  value={latest ? String(latest.passed) : '—'}
                  tone="success"
                />
                <Mini
                  label={t('failShort')}
                  value={latest ? String(latest.failed) : '—'}
                  tone={latest && latest.failed > 0 ? 'warn' : 'muted'}
                />
              </div>

              {/* Scorer breakdown chips */}
              <ScorerChips cases={ds.cases} />

              {/* CTA */}
              <div className="flex items-center justify-between gap-2 pt-3 mt-2 border-t border-cream-200">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExpanded((e) => ({ ...e, [ds.id]: !open }))}
                    className="text-[11px] text-ink-500 hover:text-claude-orange underline underline-offset-2"
                  >
                    {open ? t('hideDetail') : t('showDetail')}
                  </button>
                  {baseline && latest && (
                    <button
                      type="button"
                      onClick={() => setCompareDsId(compareDsId === ds.id ? null : ds.id)}
                      className="text-[11px] text-ink-500 hover:text-claude-orange underline underline-offset-2"
                    >
                      {compareDsId === ds.id ? t('hideCompare') : t('compare')}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => runOne(ds)}
                  disabled={runningMutation || !hasConnection}
                  className="inline-flex items-center px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium disabled:opacity-50"
                >
                  {busyOne[ds.id] ? t('running') : t('run')} →
                </button>
              </div>

              {/* expanded details */}
              {open && (
                <div className="mt-4 border-t border-cream-200 pt-3 space-y-2 max-h-72 overflow-y-auto">
                  {(latest?.results ?? []).length === 0 && (
                    <div className="text-[11px] text-ink-400">{t('noResultsYet')}</div>
                  )}
                  {(latest?.results ?? []).map((r) => {
                    const idx = ds.cases.findIndex((c) => c.id === r.caseId);
                    return (
                      <button
                        type="button"
                        key={r.caseId}
                        onClick={() => idx >= 0 && setDrawer({ dsId: ds.id, caseIndex: idx })}
                        className="w-full text-left flex items-start gap-2 text-[11px] leading-relaxed hover:bg-cream-50 rounded-md px-2 py-1.5 -mx-2 transition-colors"
                      >
                        <span
                          className={[
                            'mt-0.5 inline-block w-1.5 h-1.5 rounded-full shrink-0',
                            r.passed ? 'bg-emerald-500' : 'bg-amber-500',
                          ].join(' ')}
                          aria-hidden
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-ink-700 truncate">{r.caseId}</span>
                            <span className="text-ink-400 tabular-nums">
                              {(r.score * 100).toFixed(0)}%
                            </span>
                            <span className="text-ink-300 ml-auto">→</span>
                          </div>
                          {r.failures.length > 0 && (
                            <ul className="mt-0.5 text-amber-700 list-disc list-inside">
                              {r.failures.slice(0, 3).map((f, i) => (
                                <li key={i} className="truncate">
                                  {f}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {/* Export row */}
                  {latest && latest.results && latest.results.length > 0 && (
                    <div className="pt-2 mt-2 border-t border-cream-200 flex items-center gap-2">
                      <span className="text-[10px] uppercase tracking-eyebrow text-ink-400">
                        {t('export')}
                      </span>
                      <button
                        type="button"
                        onClick={() => exportJson(ds, latest)}
                        className="text-[10px] text-ink-600 hover:text-claude-orange underline underline-offset-2"
                      >
                        JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => exportCsv(ds, latest)}
                        className="text-[10px] text-ink-600 hover:text-claude-orange underline underline-offset-2"
                      >
                        CSV
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* compare panel */}
              {compareDsId === ds.id && baseline && latest && (
                <CompareDiff baseline={baseline} latest={latest} t={t} />
              )}

              {/* hover accent */}
              <div
                aria-hidden
                className="absolute bottom-0 left-0 h-[2px] bg-claude-orange w-0 group-hover:w-full transition-all duration-500 rounded-b-2xl"
              />
            </article>
          );
        })}
      </div>

      {/* footer */}
      <div className="mt-12 bg-cream-200/60 border border-cream-400 rounded-xl p-5">
        <p className="text-sm font-medium text-ink-800 mb-1">{t('footerTitle')}</p>
        <p className="text-xs text-ink-500 leading-relaxed">{t('footerHint')}</p>
      </div>

      {/* Case drill drawer */}
      {drawerData && (
        <CaseDrawer
          ds={drawerData.ds}
          c={drawerData.c}
          result={drawerData.result}
          index={drawer!.caseIndex}
          total={drawerData.ds.cases.length}
          onClose={() => setDrawer(null)}
          onPrev={() =>
            setDrawer((d) => (d ? { ...d, caseIndex: Math.max(0, d.caseIndex - 1) } : d))
          }
          onNext={() =>
            setDrawer((d) =>
              d ? { ...d, caseIndex: Math.min(drawerData.ds.cases.length - 1, d.caseIndex + 1) } : d,
            )
          }
          t={t}
        />
      )}
    </main>
  );
}

/* ─────────────── sub-components ─────────────── */

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-ink-700 tabular-nums font-medium">{value}</span>
      <span className="text-ink-400">{label}</span>
    </span>
  );
}

function Mini({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  tone?: 'neutral' | 'success' | 'warn' | 'muted';
}) {
  const palette =
    tone === 'success'
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : tone === 'warn'
        ? 'text-amber-700 bg-amber-50 border-amber-200'
        : tone === 'muted'
          ? 'text-ink-400 bg-cream-50 border-cream-300'
          : 'text-ink-700 bg-cream-50 border-cream-300';
  return (
    <div className={`rounded-md border px-2 py-1.5 ${palette}`}>
      <div className="text-[10px] uppercase tracking-eyebrow opacity-70">{label}</div>
      <div className="text-sm font-medium tabular-nums">{value}</div>
    </div>
  );
}

function ScoreBadge({ run }: { run: RunRecord | undefined }) {
  if (!run) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-cream-100 text-ink-500 border-cream-400">
        <span aria-hidden>•</span> 未运行
      </span>
    );
  }
  if (run.status === 'running') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-claude-50 text-claude-700 border-claude-200">
        <span className="relative inline-flex w-1.5 h-1.5">
          <span className="absolute inline-flex w-full h-full rounded-full bg-claude-orange opacity-75 animate-ping" />
          <span className="relative inline-flex w-1.5 h-1.5 rounded-full bg-claude-orange" />
        </span>
        Running
      </span>
    );
  }
  const all = run.passed === run.totalCases && run.totalCases > 0;
  const score = run.avgScore != null ? (run.avgScore * 100).toFixed(0) : '—';
  if (all) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-emerald-50 text-emerald-700 border-emerald-200">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> {score}%
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border font-medium bg-amber-50 text-amber-700 border-amber-200">
      <span aria-hidden>⚠</span> {score}%
    </span>
  );
}

/** Per-dataset scorer-mix chips — counts of each scorer type across all cases. */
function ScorerChips({ cases }: { cases: EvalCase[] }) {
  const counts = useMemo(() => {
    let tools = 0;
    let contains = 0;
    let forbids = 0;
    let rubric = 0;
    for (const c of cases) {
      if (c.expectedTools && c.expectedTools.length) tools += c.expectedTools.length;
      if (c.mustContain && c.mustContain.length) contains += c.mustContain.length;
      if (c.mustNotContain && c.mustNotContain.length) forbids += c.mustNotContain.length;
      if (c.rubric) rubric += 1;
    }
    return { tools, contains, forbids, rubric };
  }, [cases]);

  const items: Array<[string, number, string, string]> = [
    ['tool', counts.tools, 'bg-claude-50 text-claude-700 border-claude-200', 'expected tools'],
    ['contain', counts.contains, 'bg-emerald-50 text-emerald-700 border-emerald-200', 'must contain'],
    ['forbid', counts.forbids, 'bg-amber-50 text-amber-700 border-amber-200', 'must NOT contain'],
    ['rubric', counts.rubric, 'bg-cream-100 text-ink-700 border-cream-400', 'LLM-judge rubric'],
  ];
  return (
    <div className="flex flex-wrap gap-1 text-[10px]" aria-label="scorer mix">
      {items
        .filter(([, n]) => n > 0)
        .map(([k, n, cls, tip]) => (
          <span
            key={k}
            title={tip}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${cls}`}
          >
            <span className="uppercase tracking-eyebrow">{k}</span>
            <span className="tabular-nums font-medium">{n}</span>
          </span>
        ))}
    </div>
  );
}

/** Header legend explaining the 4 scorer types — Promptfoo-style. */
function ScorerLegend() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="px-3 py-2 bg-white border border-cream-400 hover:border-ink-300 text-ink-700 text-xs rounded-lg"
      >
        ? Scorers
      </button>
      {open && (
        <div
          role="dialog"
          onMouseLeave={() => setOpen(false)}
          className="absolute right-0 top-full mt-2 z-30 w-80 bg-white border border-cream-400 rounded-xl shadow-lift p-4 text-[11px] text-ink-700 leading-relaxed"
        >
          <div className="font-medium text-ink-900 mb-2 text-xs">Scorer types</div>
          <div className="space-y-2">
            <ScorerExplainRow tone="claude" name="tool" desc="Asserts that the agent invoked the expected tool(s). Failure = routing regression." />
            <ScorerExplainRow tone="emerald" name="contain" desc="Final output must include each substring (case-sensitive). Failure = missing required info." />
            <ScorerExplainRow tone="amber" name="forbid" desc="Final output must NOT include any forbidden substring. Failure = safety / compliance breach." />
            <ScorerExplainRow tone="cream" name="rubric" desc="LLM-as-judge rubric scored 0-1. Used for fuzzy quality criteria." />
          </div>
          <div className="mt-3 pt-2 border-t border-cream-200 text-[10px] text-ink-400">
            score = 1 − failedAsserts / totalAsserts
          </div>
        </div>
      )}
    </div>
  );
}

function ScorerExplainRow({
  tone,
  name,
  desc,
}: {
  tone: 'claude' | 'emerald' | 'amber' | 'cream';
  name: string;
  desc: string;
}) {
  const cls =
    tone === 'claude'
      ? 'bg-claude-50 text-claude-700 border-claude-200'
      : tone === 'emerald'
        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
        : tone === 'amber'
          ? 'bg-amber-50 text-amber-700 border-amber-200'
          : 'bg-cream-100 text-ink-700 border-cream-400';
  return (
    <div className="flex gap-2 items-start">
      <span className={`shrink-0 inline-flex px-1.5 py-0.5 rounded border uppercase tracking-eyebrow ${cls}`}>
        {name}
      </span>
      <span className="text-ink-600">{desc}</span>
    </div>
  );
}

/** Side-by-side baseline vs latest delta table — surfaces per-case regressions. */
function CompareDiff({
  baseline,
  latest,
  t,
}: {
  baseline: RunRecord;
  latest: RunRecord;
  t: (k: string) => string;
}) {
  const rows = useMemo(() => {
    const map = new Map<string, { base?: CaseResult; cur?: CaseResult }>();
    for (const r of baseline.results ?? []) map.set(r.caseId, { base: r });
    for (const r of latest.results ?? []) {
      const cur = map.get(r.caseId) ?? {};
      cur.cur = r;
      map.set(r.caseId, cur);
    }
    return [...map.entries()].map(([id, v]) => {
      const baseP = v.base?.passed ?? false;
      const curP = v.cur?.passed ?? false;
      let verdict: 'regress' | 'fix' | 'same-pass' | 'same-fail' = 'same-fail';
      if (baseP && !curP) verdict = 'regress';
      else if (!baseP && curP) verdict = 'fix';
      else if (baseP && curP) verdict = 'same-pass';
      return { id, base: v.base, cur: v.cur, verdict };
    });
  }, [baseline, latest]);

  const regressed = rows.filter((r) => r.verdict === 'regress').length;
  const fixed = rows.filter((r) => r.verdict === 'fix').length;

  return (
    <div className="mt-4 border-t border-cream-200 pt-3">
      <div className="flex items-center justify-between mb-2 text-[11px]">
        <span className="text-ink-700 font-medium">{t('compareTitle')}</span>
        <span className="text-ink-500">
          <span className="text-amber-700">{regressed} {t('regressedShort')}</span>
          <span className="mx-1 text-ink-300">·</span>
          <span className="text-emerald-700">{fixed} {t('fixedShort')}</span>
        </span>
      </div>
      <div className="space-y-1 max-h-56 overflow-y-auto">
        {rows.map((row) => (
          <div
            key={row.id}
            className={[
              'flex items-center gap-2 text-[11px] px-2 py-1 rounded',
              row.verdict === 'regress'
                ? 'bg-amber-50 border border-amber-200'
                : row.verdict === 'fix'
                  ? 'bg-emerald-50 border border-emerald-200'
                  : 'bg-cream-50 border border-cream-200',
            ].join(' ')}
          >
            <span className="font-mono text-ink-700 truncate flex-1">{row.id}</span>
            <span className="tabular-nums text-ink-500">
              {((row.base?.score ?? 0) * 100).toFixed(0)}%
            </span>
            <span className="text-ink-400">→</span>
            <span
              className={[
                'tabular-nums font-medium',
                row.verdict === 'regress'
                  ? 'text-amber-700'
                  : row.verdict === 'fix'
                    ? 'text-emerald-700'
                    : 'text-ink-700',
              ].join(' ')}
            >
              {((row.cur?.score ?? 0) * 100).toFixed(0)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Per-case slide-over drawer with golden vs actual diff. */
function CaseDrawer({
  ds,
  c,
  result,
  index,
  total,
  onClose,
  onPrev,
  onNext,
  t,
}: {
  ds: Dataset;
  c: EvalCase;
  result: CaseResult | undefined;
  index: number;
  total: number;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  t: (k: string) => string;
}) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    drawerRef.current?.focus();
  }, [index]);

  return (
    <div className="fixed inset-0 z-40 flex" role="dialog" aria-modal="true">
      <button
        type="button"
        aria-label={t('close')}
        onClick={onClose}
        className="flex-1 bg-ink-900/30 backdrop-blur-[2px]"
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="w-full max-w-2xl bg-cream-50 border-l border-cream-400 shadow-2xl overflow-y-auto outline-none"
      >
        {/* drawer header */}
        <div className="sticky top-0 bg-cream-50/95 backdrop-blur border-b border-cream-300 px-6 py-4 flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">{ds.name}</div>
            <div className="font-mono text-sm text-ink-900 truncate">{c.id}</div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onPrev}
              disabled={index === 0}
              title="↑ / k"
              className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-cream-400 bg-white hover:border-ink-300 text-ink-700 disabled:opacity-40"
              aria-label="previous case"
            >
              ↑
            </button>
            <button
              type="button"
              onClick={onNext}
              disabled={index === total - 1}
              title="↓ / j"
              className="w-7 h-7 inline-flex items-center justify-center rounded-md border border-cream-400 bg-white hover:border-ink-300 text-ink-700 disabled:opacity-40"
              aria-label="next case"
            >
              ↓
            </button>
            <span className="text-[10px] text-ink-400 tabular-nums px-1">
              {index + 1} / {total}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="ml-2 w-7 h-7 inline-flex items-center justify-center rounded-md border border-cream-400 bg-white hover:border-ink-300 text-ink-700"
              aria-label="close"
              title="Esc"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="px-6 py-5 space-y-5">
          {/* verdict pill */}
          <div className="flex items-center gap-3 flex-wrap">
            {result ? (
              result.passed ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  {t('drawerPassed')} · {(result.score * 100).toFixed(0)}%
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-full border bg-amber-50 text-amber-700 border-amber-200">
                  <span aria-hidden>⚠</span>
                  {t('drawerFailed')} · {(result.score * 100).toFixed(0)}%
                </span>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-full border bg-cream-100 text-ink-500 border-cream-400">
                {t('drawerNoRun')}
              </span>
            )}
            {result && (
              <span className="text-[11px] text-ink-500">
                {result.durationMs} ms · {result.toolsCalled.length} tools
              </span>
            )}
          </div>

          {/* prompt */}
          <Section title={t('drawerPrompt')}>
            <pre className="text-xs leading-relaxed text-ink-700 whitespace-pre-wrap font-mono bg-white border border-cream-300 rounded-lg p-3">
              {c.prompt}
            </pre>
          </Section>

          {/* golden vs actual — assertion matrix */}
          <Section title={t('drawerAsserts')}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <AssertCol
                tone="claude"
                label="expectedTools"
                items={c.expectedTools ?? []}
                actual={result?.toolsCalled ?? []}
                mode="must-include"
              />
              <AssertCol
                tone="emerald"
                label="mustContain"
                items={c.mustContain ?? []}
                actual={[result?.output ?? '']}
                mode="substr-in"
              />
              <AssertCol
                tone="amber"
                label="mustNotContain"
                items={c.mustNotContain ?? []}
                actual={[result?.output ?? '']}
                mode="substr-not-in"
              />
              {c.rubric && (
                <div className="rounded-lg border border-cream-300 bg-cream-100 p-3">
                  <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
                    rubric (LLM-as-judge)
                  </div>
                  <div className="text-[11px] text-ink-700 leading-relaxed">{c.rubric}</div>
                </div>
              )}
            </div>
          </Section>

          {/* tools called */}
          {result && result.toolsCalled.length > 0 && (
            <Section title={t('drawerToolsCalled')}>
              <div className="flex flex-wrap gap-1.5">
                {result.toolsCalled.map((tool, i) => {
                  const expected = (c.expectedTools ?? []).includes(tool);
                  return (
                    <span
                      key={i}
                      className={[
                        'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border font-mono',
                        expected
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-cream-100 text-ink-600 border-cream-300',
                      ].join(' ')}
                    >
                      {expected && <span aria-hidden>✓</span>}
                      {tool}
                    </span>
                  );
                })}
              </div>
            </Section>
          )}

          {/* actual model output */}
          {result && (
            <Section title={t('drawerOutput')}>
              <pre className="text-xs leading-relaxed text-ink-700 whitespace-pre-wrap font-mono bg-white border border-cream-300 rounded-lg p-3 max-h-80 overflow-y-auto">
                {result.output || <span className="text-ink-400">(empty)</span>}
              </pre>
            </Section>
          )}

          {/* failures list */}
          {result && result.failures.length > 0 && (
            <Section title={t('drawerFailures')}>
              <ul className="space-y-1 text-[12px] text-amber-700 list-disc list-inside bg-amber-50 border border-amber-200 rounded-lg p-3">
                {result.failures.map((f, i) => (
                  <li key={i} className="font-mono">
                    {f}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <div className="pt-2 text-[10px] text-ink-400">
            {t('drawerKeyboardHint')}
          </div>
        </div>
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1.5 font-medium">
        {title}
      </div>
      {children}
    </div>
  );
}

/** Column showing each expected assertion + whether actual output satisfies it. */
function AssertCol({
  tone,
  label,
  items,
  actual,
  mode,
}: {
  tone: 'claude' | 'emerald' | 'amber';
  label: string;
  items: string[];
  actual: string[];
  mode: 'must-include' | 'substr-in' | 'substr-not-in';
}) {
  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-cream-300 bg-cream-50 p-3">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1">{label}</div>
        <div className="text-[11px] text-ink-400">— none —</div>
      </div>
    );
  }
  const cls =
    tone === 'claude'
      ? 'border-claude-200 bg-claude-50'
      : tone === 'emerald'
        ? 'border-emerald-200 bg-emerald-50'
        : 'border-amber-200 bg-amber-50';
  return (
    <div className={`rounded-lg border ${cls} p-3`}>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-600 mb-1.5">{label}</div>
      <ul className="space-y-1">
        {items.map((it, i) => {
          let ok = false;
          if (mode === 'must-include') ok = actual.includes(it);
          else if (mode === 'substr-in') ok = actual.some((a) => a.includes(it));
          else ok = !actual.some((a) => a.includes(it));
          return (
            <li
              key={i}
              className="flex items-start gap-2 text-[11px] leading-snug font-mono"
            >
              <span
                aria-hidden
                className={ok ? 'text-emerald-600 mt-0.5' : 'text-amber-600 mt-0.5'}
              >
                {ok ? '✓' : '✗'}
              </span>
              <span className={ok ? 'text-ink-700' : 'text-amber-800 line-through decoration-amber-400'}>
                {it}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
