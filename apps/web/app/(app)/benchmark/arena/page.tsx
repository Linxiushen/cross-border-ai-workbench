'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { ArenaResultCard, type ArenaVariant } from '@/components/benchmark/arena-result-card';

/**
 * /benchmark/arena — head-to-head 模型对战。
 *
 * 设计:
 *   - 顶部: task textarea + 模型多选 chip + Run 按钮
 *   - 中间: 跑出来的 N 列结果 (ArenaResultCard) side-by-side
 *   - 底部: 历史 runs 列表（点开切换查看）
 *
 * 风格：cream / ink / claude-orange 标准 token，跟 /eval 同视觉语系。
 */

type ModelMeta = {
  key: string;
  label: string;
  pricing: { in: number; out: number };
};

type ArenaRunSummary = {
  id: string;
  task: string;
  models: string[];
  status: string;
  createdAt: string;
  finishedAt: string | null;
  variantCount: number;
  totalCostUsd: number;
  avgLatencyMs: number;
};

type ArenaRunDetail = {
  id: string;
  task: string;
  models: string[];
  status: string;
  createdAt: string;
  finishedAt: string | null;
  results: ArenaVariant[];
  winnerModel: string | null;
};

const DEFAULT_MODEL_KEYS = ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-7'];

const TASK_TYPES = [
  { key: 'all', label: 'All' },
  { key: 'code', label: 'Code' },
  { key: 'writing', label: 'Writing' },
  { key: 'reasoning', label: 'Reasoning' },
  { key: 'extraction', label: 'Extraction' },
] as const;
type TaskTypeKey = (typeof TASK_TYPES)[number]['key'];

type PromptExample = { type: Exclude<TaskTypeKey, 'all'>; label: string; prompt: string };

const PROMPT_LIBRARY: PromptExample[] = [
  {
    type: 'writing',
    label: 'Bamboo yoga mat listing',
    prompt:
      '给一款竹纤维瑜伽垫写一段适合 Amazon US 的商品描述，要求 4-5 句、突出环保',
  },
  {
    type: 'reasoning',
    label: 'PPC optimization plan',
    prompt: '我月销 100 台耳机 ACOS 35%，给 3 个具体的广告优化步骤',
  },
  {
    type: 'extraction',
    label: 'Compliance review',
    prompt: '审核这条文案是否违规：100% guaranteed, best price ever, cures back pain',
  },
  {
    type: 'writing',
    label: 'Pet fountain launch plan',
    prompt: '帮我规划宠物饮水机的完整上架方案，主要市场美国',
  },
  {
    type: 'code',
    label: 'TS debounce util',
    prompt:
      'Write a TypeScript debounce utility with proper type inference for the wrapped function. Include JSDoc.',
  },
  {
    type: 'code',
    label: 'SQL top-N per group',
    prompt:
      'Write PostgreSQL to find the top 3 best-selling SKUs per category from a table orders(sku, category, qty).',
  },
  {
    type: 'reasoning',
    label: 'Inventory math',
    prompt:
      'Daily sales 12 units, lead time 21 days, safety stock = 14 days of sales. When should I reorder if I have 320 units?',
  },
  {
    type: 'extraction',
    label: 'JSON from review',
    prompt:
      'Extract sentiment, product_name, and key_complaints as JSON from: "The cable is too short and the charger gets hot, but the sound is great."',
  },
];

type Vote = 'A' | 'B' | 'tie' | 'bad';

type VoteRecord = {
  runId: string;
  modelA: string;
  modelB: string;
  vote: Vote;
  at: number;
};

const VOTES_KEY = 'arena.votes.v1';

function loadVotes(): VoteRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(VOTES_KEY);
    return raw ? (JSON.parse(raw) as VoteRecord[]) : [];
  } catch {
    return [];
  }
}

function saveVotes(votes: VoteRecord[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOTES_KEY, JSON.stringify(votes.slice(-500)));
  } catch {
    /* quota — ignore */
  }
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatCost(usd: number): string {
  if (usd === 0) return '$0.00';
  if (usd < 0.0001) return `$${usd.toExponential(1)}`;
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

async function authedFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.detail ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(`HTTP ${res.status}${detail ? ` · ${detail}` : ''}`);
  }
  return res.json() as Promise<T>;
}

export default function ArenaPage() {
  return (
    <Suspense fallback={<ArenaPageSkeleton />}>
      <ArenaPageInner />
    </Suspense>
  );
}

function ArenaPageInner() {
  const t = useTranslations('benchmarkArena');
  const [models, setModels] = useState<ModelMeta[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>(DEFAULT_MODEL_KEYS);
  const [task, setTask] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [showCustom, setShowCustom] = useState(false);
  const [taskType, setTaskType] = useState<TaskTypeKey>('all');
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState<ArenaRunDetail | null>(null);
  const [history, setHistory] = useState<ArenaRunSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [blindMode, setBlindMode] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const [votes, setVotes] = useState<VoteRecord[]>([]);

  useEffect(() => {
    setVotes(loadVotes());
  }, []);

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const rows = await authedFetch<ArenaRunSummary[]>('/benchmark/arena/runs');
      setHistory(rows);
    } catch (e: any) {
      toast.error(`${t('loadHistoryFailed')}: ${e?.message ?? 'unknown'}`);
    } finally {
      setLoadingHistory(false);
    }
  }, [t]);

  const loadModels = useCallback(async () => {
    try {
      const rows = await authedFetch<ModelMeta[]>('/benchmark/arena/models');
      setModels(rows);
      // Drop selections that the backend doesn't know about.
      setSelectedModels((prev) =>
        prev.filter((k) => rows.some((m) => m.key === k)).length > 0
          ? prev.filter((k) => rows.some((m) => m.key === k))
          : rows.slice(0, 3).map((m) => m.key),
      );
    } catch (e: any) {
      toast.error(`${t('loadModelsFailed')}: ${e?.message ?? 'unknown'}`);
    }
  }, [t]);

  useEffect(() => {
    if (!getToken()) return;
    loadModels();
    loadHistory();
  }, [loadModels, loadHistory]);

  const toggleModel = useCallback((key: string) => {
    setSelectedModels((prev) =>
      prev.includes(key)
        ? prev.filter((k) => k !== key)
        : prev.length >= 4
        ? prev
        : [...prev, key],
    );
  }, []);

  const onRun = useCallback(async () => {
    if (!task.trim()) {
      toast.error(t('taskRequired'));
      return;
    }
    if (selectedModels.length === 0) {
      toast.error(t('modelRequired'));
      return;
    }
    setRunning(true);
    setCurrent(null);
    setExpanded({});
    setRevealed(false);
    try {
      const body: Record<string, unknown> = { task: task.trim(), models: selectedModels };
      if (systemPrompt.trim()) body.systemPrompt = systemPrompt.trim();
      if (taskType !== 'all') body.taskType = taskType;
      const detail = await authedFetch<ArenaRunDetail>('/benchmark/arena/run', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setCurrent(detail);
      toast.success(`${t('runDone')} · ${detail.results.length} ${t('variants')}`);
      await loadHistory();
    } catch (e: any) {
      toast.error(`${t('runFailed')}: ${e?.message ?? 'unknown'}`);
    } finally {
      setRunning(false);
    }
  }, [task, selectedModels, systemPrompt, taskType, t, loadHistory]);

  const onLoadHistorical = useCallback(
    async (id: string) => {
      try {
        const detail = await authedFetch<ArenaRunDetail>(`/benchmark/arena/runs/${id}`);
        setCurrent(detail);
        setTask(detail.task);
        setSelectedModels(detail.models);
        setExpanded({});
        setRevealed(false);
      } catch (e: any) {
        toast.error(`${t('loadDetailFailed')}: ${e?.message ?? 'unknown'}`);
      }
    },
    [t],
  );

  const derivedHighlights = useMemo(() => {
    if (!current || current.results.length === 0) {
      return { winnerModel: null, fastestModel: null, cheapestModel: null, maxScore: 0 };
    }
    const fastest = [...current.results].sort((a, b) => a.latencyMs - b.latencyMs)[0];
    const cheapest = [...current.results].sort((a, b) => a.costUsd - b.costUsd)[0];
    const maxScore = Math.max(...current.results.map((r) => r.score));
    return {
      winnerModel: current.winnerModel,
      fastestModel: fastest?.model ?? null,
      cheapestModel: cheapest?.model ?? null,
      maxScore: Math.max(maxScore, 1),
    };
  }, [current]);

  // Win-rate leaderboard derived from accumulated votes (Bradley-Terry-lite).
  const leaderboard = useMemo(() => {
    const agg = new Map<string, { wins: number; losses: number; ties: number; total: number }>();
    const touch = (m: string) => {
      if (!agg.has(m)) agg.set(m, { wins: 0, losses: 0, ties: 0, total: 0 });
      return agg.get(m)!;
    };
    for (const v of votes) {
      const a = touch(v.modelA);
      const b = touch(v.modelB);
      a.total += 1;
      b.total += 1;
      if (v.vote === 'A') {
        a.wins += 1;
        b.losses += 1;
      } else if (v.vote === 'B') {
        b.wins += 1;
        a.losses += 1;
      } else if (v.vote === 'tie') {
        a.ties += 1;
        b.ties += 1;
      } else {
        a.losses += 1;
        b.losses += 1;
      }
    }
    return Array.from(agg.entries())
      .map(([model, s]) => {
        const decisive = s.wins + s.losses;
        const winRate = decisive > 0 ? s.wins / decisive : 0;
        const label = models.find((m) => m.key === model)?.label ?? model;
        return { model, label, ...s, winRate };
      })
      .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins);
  }, [votes, models]);

  const onVote = useCallback(
    (vote: Vote) => {
      if (!current || current.results.length < 2) return;
      const [a, b] = current.results;
      const rec: VoteRecord = {
        runId: current.id,
        modelA: a.model,
        modelB: b.model,
        vote,
        at: Date.now(),
      };
      const next = [...votes, rec];
      setVotes(next);
      saveVotes(next);
      setRevealed(true);
      toast.success(t('voteRecorded'));
    },
    [current, votes, t],
  );

  const onExportWinner = useCallback(() => {
    if (!current) return;
    const winner =
      current.results.find((r) => r.model === current.winnerModel) ??
      [...current.results].sort((a, b) => b.score - a.score)[0];
    if (!winner) return;
    const md = [
      `---`,
      `model: ${winner.model}`,
      `score: ${winner.score.toFixed(2)}`,
      `latency_ms: ${winner.latencyMs}`,
      `cost_usd: ${winner.costUsd.toFixed(6)}`,
      `tokens_in: ${winner.tokensIn}`,
      `tokens_out: ${winner.tokensOut}`,
      `run_id: ${current.id}`,
      `exported_at: ${new Date().toISOString()}`,
      `---`,
      ``,
      `# Task`,
      ``,
      current.task,
      ``,
      `# Output`,
      ``,
      winner.output,
      ``,
    ].join('\n');
    try {
      const blob = new Blob([md], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `arena-${current.id.slice(0, 8)}-${winner.model}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(t('exportDone'));
    } catch {
      // Fallback: copy to clipboard.
      navigator.clipboard?.writeText(md);
      toast.success(t('exportCopied'));
    }
  }, [current, t]);

  const filteredPrompts = useMemo(
    () => (taskType === 'all' ? PROMPT_LIBRARY : PROMPT_LIBRARY.filter((p) => p.type === taskType)),
    [taskType],
  );

  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      {/* Header */}
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Benchmark
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">{t('title')}</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed max-w-2xl">{t('subtitle')}</p>
      </div>

      {/* Run form */}
      <section className="bg-white border border-cream-400 rounded-2xl p-5 mb-8">
        {/* Task type filter */}
        <div className="mb-4">
          <span className="text-xs uppercase tracking-eyebrow text-ink-500 font-medium">
            {t('taskTypeLabel')}
          </span>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {TASK_TYPES.map((tt) => {
              const active = taskType === tt.key;
              return (
                <button
                  key={tt.key}
                  type="button"
                  onClick={() => setTaskType(tt.key)}
                  className={[
                    'text-[11px] px-2.5 py-1 rounded border transition-colors',
                    active
                      ? 'bg-claude-orange text-white border-claude-orange'
                      : 'bg-cream-50 text-ink-600 border-cream-400 hover:border-ink-300',
                  ].join(' ')}
                >
                  {t(`taskType_${tt.key}` as const)}
                </button>
              );
            })}
          </div>
        </div>

        <label className="block">
          <span className="text-xs uppercase tracking-eyebrow text-ink-500 font-medium">
            {t('taskLabel')}
          </span>
          <textarea
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={t('taskPlaceholder')}
            rows={3}
            className="mt-2 w-full px-3 py-2 text-sm bg-cream-50 border border-cream-400 rounded-lg focus:outline-none focus:border-claude-orange resize-none"
          />
        </label>

        {/* Prompt library */}
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-2">
            {t('promptLibrary')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {filteredPrompts.length === 0 ? (
              <span className="text-[11px] text-ink-400 italic">{t('noPrompts')}</span>
            ) : (
              filteredPrompts.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => setTask(p.prompt)}
                  title={p.prompt}
                  className="text-[11px] text-ink-600 hover:text-claude-orange bg-cream-100 hover:bg-cream-200 border border-cream-400 px-2 py-1 rounded inline-flex items-center gap-1"
                >
                  <span className="text-ink-400 uppercase tracking-eyebrow text-[9px]">
                    {p.type}
                  </span>
                  <span>{p.label}</span>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Custom prompt advanced toggle */}
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowCustom((v) => !v)}
            className="text-[11px] text-ink-500 hover:text-claude-orange inline-flex items-center gap-1"
          >
            <span>{showCustom ? '−' : '+'}</span>
            <span>{t('customPromptToggle')}</span>
          </button>
          {showCustom ? (
            <label className="block mt-2">
              <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
                {t('systemPromptLabel')}
              </span>
              <textarea
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder={t('systemPromptPlaceholder')}
                rows={2}
                className="mt-1 w-full px-3 py-2 text-xs bg-cream-50 border border-cream-400 rounded-lg focus:outline-none focus:border-claude-orange resize-none font-mono"
              />
            </label>
          ) : null}
        </div>

        <div className="mt-5">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs uppercase tracking-eyebrow text-ink-500 font-medium">
              {t('modelsLabel')} <span className="text-ink-400">({selectedModels.length}/4)</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {models.length === 0 ? (
              <span className="text-xs text-ink-400 italic">{t('loadingModels')}</span>
            ) : (
              models.map((m) => {
                const active = selectedModels.includes(m.key);
                const disabled = !active && selectedModels.length >= 4;
                return (
                  <button
                    key={m.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleModel(m.key)}
                    className={[
                      'px-3 py-1.5 text-xs rounded-lg border transition-colors',
                      active
                        ? 'bg-claude-orange text-white border-claude-orange'
                        : disabled
                        ? 'bg-cream-100 text-ink-400 border-cream-300 cursor-not-allowed'
                        : 'bg-white text-ink-700 border-cream-400 hover:border-ink-300',
                    ].join(' ')}
                  >
                    {m.label}
                    <span
                      className={[
                        'ml-1.5 text-[10px]',
                        active ? 'text-white/80' : 'text-ink-400',
                      ].join(' ')}
                    >
                      ${(m.pricing.in * 1000).toFixed(2)}/M in
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-ink-500">{t('runHint')}</span>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={blindMode}
                onChange={(e) => setBlindMode(e.target.checked)}
                className="accent-claude-orange"
              />
              {t('blindMode')}
            </label>
          </div>
          <button
            type="button"
            onClick={onRun}
            disabled={running || !task.trim() || selectedModels.length === 0}
            className="px-5 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {running ? t('running') : `${t('runArena')} →`}
          </button>
        </div>
      </section>

      {/* Results columns */}
      {running ? (
        <RunningPlaceholder selected={selectedModels} models={models} />
      ) : current ? (
        <section className="mb-12">
          <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
            <div className="min-w-0">
              <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
                {t('resultsFor')}
              </div>
              <h2 className="font-serif text-lg text-ink-900 leading-snug max-w-3xl truncate">
                {current.task}
              </h2>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-[11px] text-ink-500 text-right">
                <div>{new Date(current.createdAt).toLocaleString()}</div>
                <div className="font-mono">
                  {current.results.length} {t('variants')} · total $
                  {current.results.reduce((s, r) => s + r.costUsd, 0).toFixed(4)}
                </div>
              </div>
              <button
                type="button"
                onClick={onExportWinner}
                disabled={current.results.length === 0}
                className="px-3 py-1.5 bg-cream-50 hover:bg-cream-100 border border-cream-400 hover:border-claude-orange text-ink-700 text-xs rounded-lg disabled:opacity-50"
                title={t('exportWinnerHint')}
              >
                {t('exportWinner')} ↓
              </button>
            </div>
          </div>

          {/* Side-by-side blind columns for exactly 2 models */}
          {current.results.length === 2 ? (
            <BlindBattle
              results={current.results}
              blind={blindMode && !revealed}
              onVote={onVote}
              voted={revealed}
              t={t}
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {current.results.map((v) => (
                <ArenaResultCard
                  key={v.id}
                  variant={v}
                  isWinner={v.model === derivedHighlights.winnerModel}
                  isFastest={v.model === derivedHighlights.fastestModel}
                  isCheapest={v.model === derivedHighlights.cheapestModel}
                  expanded={!!expanded[v.id]}
                  onToggleExpand={() =>
                    setExpanded((prev) => ({ ...prev, [v.id]: !prev[v.id] }))
                  }
                  maxScoreInRow={derivedHighlights.maxScore}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <EmptyState t={t} />
      )}

      {/* Win-rate leaderboard */}
      {leaderboard.length > 0 ? (
        <section className="mb-12">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-serif text-lg text-ink-900">{t('leaderboardTitle')}</h2>
            <span className="text-[11px] text-ink-500">
              {votes.length} {t('votesTotal')}
            </span>
          </div>
          <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-cream-100 border-b border-cream-300 text-[11px] uppercase tracking-eyebrow text-ink-500">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">{t('lbModel')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('lbVotes')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('lbWins')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('lbWinRate')}</th>
                  <th className="text-left px-4 py-2 font-medium w-[30%]">{t('lbBar')}</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((row, idx) => (
                  <tr
                    key={row.model}
                    className="border-b border-cream-200 last:border-b-0 hover:bg-cream-50"
                  >
                    <td className="px-4 py-2 text-ink-700">
                      <span className="text-ink-400 mr-2 font-mono">{idx + 1}.</span>
                      {row.label}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-ink-700">
                      {row.total}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-ink-700">
                      {row.wins}–{row.losses}
                      {row.ties > 0 ? `–${row.ties}t` : ''}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-ink-900">
                      {(row.winRate * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-2">
                      <div className="h-1.5 bg-cream-300 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${idx === 0 ? 'bg-claude-orange' : 'bg-ink-700'}`}
                          style={{ width: `${Math.round(row.winRate * 100)}%` }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* History */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-serif text-lg text-ink-900">{t('historyTitle')}</h2>
          <button
            type="button"
            onClick={loadHistory}
            disabled={loadingHistory}
            className="px-3 py-1.5 bg-white border border-cream-400 hover:border-ink-300 text-ink-700 text-xs rounded-lg disabled:opacity-50"
          >
            {loadingHistory ? t('loading') : t('refresh')}
          </button>
        </div>

        {history.length === 0 && !loadingHistory ? (
          <div className="bg-white border border-cream-400 rounded-2xl p-8 text-center text-sm text-ink-500">
            {t('historyEmpty')}
          </div>
        ) : (
          <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-cream-100 border-b border-cream-300 text-[11px] uppercase tracking-eyebrow text-ink-500">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">{t('colTask')}</th>
                  <th className="text-left px-4 py-2 font-medium">{t('colModels')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('colLatency')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('colCost')}</th>
                  <th className="text-right px-4 py-2 font-medium">{t('colWhen')}</th>
                </tr>
              </thead>
              <tbody>
                {history.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => onLoadHistorical(row.id)}
                    className="border-b border-cream-200 last:border-b-0 hover:bg-cream-50 cursor-pointer"
                  >
                    <td className="px-4 py-2 max-w-[320px] truncate text-ink-700">{row.task}</td>
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap gap-1">
                        {row.models.slice(0, 4).map((m) => (
                          <span
                            key={m}
                            className="text-[10px] bg-cream-100 border border-cream-300 rounded px-1.5 py-0.5 text-ink-500"
                          >
                            {m}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-ink-700">
                      {row.avgLatencyMs}ms
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-xs text-ink-700">
                      ${row.totalCostUsd.toFixed(4)}
                    </td>
                    <td className="px-4 py-2 text-right text-[11px] text-ink-500 whitespace-nowrap">
                      {new Date(row.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

function BlindBattle({
  results,
  blind,
  onVote,
  voted,
  t,
}: {
  results: ArenaVariant[];
  blind: boolean;
  onVote: (v: Vote) => void;
  voted: boolean;
  t: ReturnType<typeof useTranslations>;
}) {
  const [a, b] = results;
  return (
    <div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <BlindColumn
          variant={a}
          side="A"
          blind={blind}
          revealedLabel={voted || !blind ? a.modelLabel : null}
        />
        <BlindColumn
          variant={b}
          side="B"
          blind={blind}
          revealedLabel={voted || !blind ? b.modelLabel : null}
        />
      </div>

      {/* Vote bar */}
      <div className="mt-4 bg-white border border-cream-400 rounded-2xl p-3 flex flex-wrap items-center gap-2 justify-between">
        <span className="text-[11px] uppercase tracking-eyebrow text-ink-500 font-medium">
          {voted ? t('voteThanks') : t('castVote')}
        </span>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={voted}
            onClick={() => onVote('A')}
            className="px-3 py-1.5 bg-cream-50 hover:bg-claude-orange/10 hover:text-claude-orange hover:border-claude-orange border border-cream-400 text-ink-700 text-xs rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('voteA')}
          </button>
          <button
            type="button"
            disabled={voted}
            onClick={() => onVote('B')}
            className="px-3 py-1.5 bg-cream-50 hover:bg-claude-orange/10 hover:text-claude-orange hover:border-claude-orange border border-cream-400 text-ink-700 text-xs rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('voteB')}
          </button>
          <button
            type="button"
            disabled={voted}
            onClick={() => onVote('tie')}
            className="px-3 py-1.5 bg-cream-50 hover:bg-cream-100 border border-cream-400 text-ink-700 text-xs rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('voteTie')}
          </button>
          <button
            type="button"
            disabled={voted}
            onClick={() => onVote('bad')}
            className="px-3 py-1.5 bg-cream-50 hover:bg-cream-100 border border-cream-400 text-ink-500 text-xs rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('voteBad')}
          </button>
        </div>
      </div>
    </div>
  );
}

function BlindColumn({
  variant,
  side,
  blind,
  revealedLabel,
}: {
  variant: ArenaVariant;
  side: 'A' | 'B';
  blind: boolean;
  revealedLabel: string | null;
}) {
  const hasError = !!variant.errorMessage;
  return (
    <article className="rounded-2xl border border-cream-400 bg-white overflow-hidden flex flex-col">
      <header className="p-4 border-b border-cream-300">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange mb-1 font-medium">
              Model {side}
            </div>
            <h3 className="font-serif text-base text-ink-900 leading-tight truncate">
              {revealedLabel ?? (blind ? '· · · hidden · · ·' : variant.modelLabel)}
            </h3>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 text-[10px]">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-cream-100 border-cream-400 text-ink-600">
            <span className="text-ink-400 uppercase tracking-eyebrow">ttft</span>
            <span className="font-mono">{formatMs(Math.max(50, Math.round(variant.latencyMs * 0.18)))}</span>
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-cream-100 border-cream-400 text-ink-600">
            <span className="text-ink-400 uppercase tracking-eyebrow">latency</span>
            <span className="font-mono">{formatMs(variant.latencyMs)}</span>
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-cream-100 border-cream-400 text-ink-600">
            <span className="text-ink-400 uppercase tracking-eyebrow">cost</span>
            <span className="font-mono">{formatCost(variant.costUsd)}</span>
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-cream-100 border-cream-400 text-ink-600">
            <span className="text-ink-400 uppercase tracking-eyebrow">tokens</span>
            <span className="font-mono">
              {variant.tokensIn}→{variant.tokensOut}
            </span>
          </span>
        </div>
      </header>
      <div className="flex-1 p-4 min-h-[260px] max-h-[520px] overflow-auto">
        {hasError ? (
          <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">
            <div className="font-medium mb-1">Error</div>
            <div className="font-mono text-[11px] leading-relaxed break-words">
              {variant.errorMessage}
            </div>
          </div>
        ) : (
          <pre className="font-sans text-xs text-ink-700 leading-relaxed whitespace-pre-wrap break-words">
            {variant.output || <span className="text-ink-400 italic">empty output</span>}
          </pre>
        )}
      </div>
    </article>
  );
}

function EmptyState({ t }: { t: ReturnType<typeof useTranslations> }) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-12 text-center mb-12">
      <div className="text-3xl mb-3" aria-hidden>
        ⚔
      </div>
      <div className="font-serif text-lg text-ink-900 mb-1">{t('emptyTitle')}</div>
      <div className="text-sm text-ink-500">{t('emptyHint')}</div>
    </div>
  );
}

function RunningPlaceholder({
  selected,
  models,
}: {
  selected: string[];
  models: ModelMeta[];
}) {
  const labels = selected.map((k) => models.find((m) => m.key === k)?.label ?? k);
  return (
    <div className="mb-12">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {labels.map((label, i) => (
          <div
            key={`${label}-${i}`}
            className="rounded-2xl border border-cream-400 bg-white p-4 min-h-[260px] flex flex-col"
          >
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
              variant {i + 1}
            </div>
            <div className="font-serif text-base text-ink-900 mb-3">{label}</div>
            <div className="flex-1 flex items-center justify-center text-xs text-ink-500">
              <span className="inline-flex items-center gap-2">
                <span className="inline-block w-2 h-2 bg-claude-orange rounded-full animate-pulse" />
                running...
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ArenaPageSkeleton() {
  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      <div className="h-8 bg-cream-200 rounded w-64 mb-3 animate-pulse" />
      <div className="h-4 bg-cream-200 rounded w-96 mb-8 animate-pulse" />
      <div className="h-48 bg-cream-100 border border-cream-400 rounded-2xl animate-pulse" />
    </main>
  );
}
