'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, request } from '@/lib/api';
import { fmtDateTime } from '@/lib/api-ext';
import { toast } from '@/components/ui/toast';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { LoadError } from '@/components/ui/load-error';
import { friendlyError } from '@/lib/error-message';

// ─────────────── Constants ───────────────

const CATEGORIES = [
  { value: 'preference', label: '偏好' },
  { value: 'brand', label: '品牌' },
  { value: 'market', label: '市场' },
  { value: 'product', label: '产品' },
  { value: 'template', label: '模板' },
  { value: 'fact', label: '事实' },
  { value: 'other', label: '其他' },
];

const DAY_RANGES = [
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' },
  { value: 180, label: '近 180 天' },
];

// ─────────────── API types ───────────────

interface TimelineItem {
  id: string;
  key: string;
  value: string;
  category: string;
  createdAt: string;
  updatedAt: string;
  isNew: boolean;
}

interface TimelineBucket {
  date: string;
  count: number;
  items: TimelineItem[];
}

interface TimelineResp {
  days: number;
  buckets: TimelineBucket[];
  totalMemories: number;
  firstSeenAt: string | null;
}

interface StatsResp {
  total: number;
  byCategory: Array<{ category: string; count: number }>;
  recent7d: Array<{ date: string; count: number }>;
}

interface Extracted {
  key: string;
  value: string;
  category: string;
  confidence: number;
  alreadyExists: boolean;
}

const memoryApi = {
  timeline: (days: number, category?: string) =>
    request<TimelineResp>(
      `/memory/timeline?days=${days}${category ? `&category=${category}` : ''}`,
    ),
  stats: () => request<StatsResp>('/memory/stats'),
  clear: (confirm: string, category?: string) =>
    request<{ cleared: boolean; deleted: number; category: string }>(
      '/memory/clear',
      { method: 'POST', body: JSON.stringify({ confirm, category }) },
    ),
};

// ─────────────── Page shell ───────────────

export default function MemorySettingsPage() {
  return (
    <Suspense
      fallback={
        <main className="px-10 py-12 max-w-5xl mx-auto text-sm text-ink-400">
          加载中…
        </main>
      }
    >
      <MemoryInner />
    </Suspense>
  );
}

function MemoryInner() {
  const [days, setDays] = useState(30);
  const [category, setCategory] = useState<string>('');
  const [timeline, setTimeline] = useState<TimelineResp | null>(null);
  const [stats, setStats] = useState<StatsResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [tl, st] = await Promise.all([
        memoryApi.timeline(days, category || undefined),
        memoryApi.stats(),
      ]);
      if (sequence === loadSequence.current) {
        setTimeline(tl);
        setStats(st);
      }
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(friendlyError(error));
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [days, category]);

  useEffect(() => {
    void refresh();
    return () => { loadSequence.current++; };
  }, [refresh]);

  const onClear = async () => {
    const targetLabel = category
      ? CATEGORIES.find((c) => c.value === category)?.label ?? category
      : '全部';
    const ok = await confirmDialog({
      title: `清空 ${targetLabel} 记忆？`,
      body: `此操作不可逆，将永久删除你的${targetLabel}记忆条目。`,
      confirmText: '清空',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await memoryApi.clear('CLEAR MY MEMORIES', category || undefined);
      toast.success(`已清空 ${r.deleted} 条${targetLabel === '全部' ? '' : targetLabel}记忆`);
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '清空失败');
    }
  };

  const onDeleteOne = async (id: string) => {
    const ok = await confirmDialog({
      title: '删除这条记忆？',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteMemory(id);
      toast.success('已删除');
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '删除失败');
    }
  };

  return (
    <main className="px-4 sm:px-6 lg:px-10 py-8 lg:py-12 max-w-5xl mx-auto">
      <header className="mb-8">
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 font-semibold">长期记忆</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">
          Neptune 在每次对话里自动注入这些事实，让 agent 真正认识你。
          下方时间轴让你看清「它什么时候学到了什么」。
        </p>
      </header>

      {!loading && !loadError && stats && <StatsBar stats={stats} firstSeenAt={timeline?.firstSeenAt ?? null} />}

      <ConsolidationWidget onApplied={refresh} />
      <BlacklistPanel />

      <section className="mt-6 bg-white border border-cream-400 rounded-2xl p-6">
        <FilterBar
          days={days}
          setDays={setDays}
          category={category}
          setCategory={setCategory}
          onClear={onClear}
          totalShown={loading || loadError ? null : timeline?.buckets.reduce((s, b) => s + b.count, 0) ?? 0}
          clearDisabled={loading || !!loadError || !timeline?.totalMemories}
        />

        <div className="mt-5">
          {loading ? (
            <div className="py-12 text-center text-sm text-ink-400">加载中…</div>
          ) : loadError ? (
            <LoadError title="记忆时间轴加载失败" message={loadError} onRetry={() => void refresh()} />
          ) : !timeline || timeline.buckets.length === 0 ? (
            <EmptyState category={category} />
          ) : (
            <Timeline buckets={timeline.buckets} onDelete={onDeleteOne} />
          )}
        </div>
      </section>
    </main>
  );
}

// ─────────────── Stats bar ───────────────

function StatsBar({
  stats,
  firstSeenAt,
}: {
  stats: StatsResp;
  firstSeenAt: string | null;
}) {
  const max = Math.max(1, ...stats.recent7d.map((d) => d.count));
  return (
    <section className="mb-6 grid grid-cols-1 md:grid-cols-3 gap-4">
      <div className="bg-white border border-cream-400 rounded-2xl p-5">
        <div className="text-xs uppercase tracking-wider text-ink-500">
          全部记忆
        </div>
        <div className="text-3xl font-serif text-ink-900 mt-1.5">
          {stats.total}
        </div>
        <div className="text-xs text-ink-500 mt-1">
          {firstSeenAt
            ? `自 ${new Date(firstSeenAt).toLocaleDateString('zh-CN')} 起`
            : '还没有任何记忆'}
        </div>
      </div>

      <div className="bg-white border border-cream-400 rounded-2xl p-5">
        <div className="text-xs uppercase tracking-wider text-ink-500 mb-2">
          按类别
        </div>
        <div className="flex flex-wrap gap-1.5">
          {stats.byCategory.length === 0 && (
            <span className="text-xs text-ink-400">—</span>
          )}
          {stats.byCategory.map((c) => (
            <span
              key={c.category}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-cream-100 border border-cream-300 rounded text-xs"
            >
              <span className="text-ink-600">
                {CATEGORIES.find((x) => x.value === c.category)?.label ?? c.category}
              </span>
              <span className="font-medium text-ink-900">{c.count}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="bg-white border border-cream-400 rounded-2xl p-5">
        <div className="text-xs uppercase tracking-wider text-ink-500 mb-2">
          近 7 天新增
        </div>
        <div className="flex items-end gap-1 h-12">
          {stats.recent7d.map((d) => {
            const h = (d.count / max) * 100;
            return (
              <div
                key={d.date}
                className="flex-1 flex flex-col items-center justify-end gap-1"
                title={`${d.date}: ${d.count} 条`}
              >
                <div
                  className="w-full bg-claude-orange rounded-sm"
                  style={{ height: `${Math.max(4, h)}%`, opacity: d.count > 0 ? 1 : 0.15 }}
                  aria-hidden
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// ─────────────── Filter bar ───────────────

function FilterBar({
  days,
  setDays,
  category,
  setCategory,
  onClear,
  totalShown,
  clearDisabled,
}: {
  days: number;
  setDays: (n: number) => void;
  category: string;
  setCategory: (s: string) => void;
  onClear: () => void;
  totalShown: number | null;
  clearDisabled: boolean;
}) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      <h2 className="font-serif text-lg text-ink-900">时间轴</h2>
      {totalShown !== null && <span className="text-xs text-ink-400">{totalShown} 条</span>}

      <div className="ml-auto flex items-center gap-2 flex-wrap">
        <select
          aria-label="记忆时间范围"
          value={days}
          onChange={(e) => setDays(parseInt(e.target.value, 10))}
          className="px-3 py-1.5 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-700 focus:outline-none focus:border-claude-orange"
        >
          {DAY_RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>

        <select
          aria-label="记忆类别"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="px-3 py-1.5 bg-cream-50 border border-cream-400 rounded-lg text-xs text-ink-700 focus:outline-none focus:border-claude-orange"
        >
          <option value="">全部类别</option>
          {CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={onClear}
          disabled={clearDisabled}
          className="px-3 py-1.5 bg-white border border-red-300 hover:bg-red-50 text-red-600 text-xs rounded-lg transition disabled:cursor-not-allowed disabled:opacity-50"
        >
          {category ? `清空${CATEGORIES.find((c) => c.value === category)?.label}` : '清空全部'}
        </button>
      </div>
    </div>
  );
}

// ─────────────── Timeline ───────────────

function Timeline({
  buckets,
  onDelete,
}: {
  buckets: TimelineBucket[];
  onDelete: (id: string) => void;
}) {
  return (
    <ol className="relative">
      <div
        aria-hidden
        className="absolute left-[7px] top-2 bottom-2 w-px bg-cream-300"
      />
      {buckets.map((b, bi) => (
        <li key={b.date} className={bi > 0 ? 'mt-6' : ''}>
          <div className="flex items-center gap-3 mb-2">
            <span
              aria-hidden
              className="w-[15px] h-[15px] rounded-full bg-claude-orange ring-4 ring-white relative z-10"
            />
            <h3 className="font-serif text-sm text-ink-900">
              {formatBucketDate(b.date)}
            </h3>
            <span className="text-xs text-ink-400">{b.count} 条</span>
          </div>
          <div className="ml-7 space-y-1.5">
            {b.items.map((it) => (
              <TimelineRow key={it.id} item={it} onDelete={onDelete} />
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

function TimelineRow({
  item,
  onDelete,
}: {
  item: TimelineItem;
  onDelete: (id: string) => void;
}) {
  const catLabel = useMemo(
    () => CATEGORIES.find((c) => c.value === item.category)?.label ?? item.category,
    [item.category],
  );
  return (
    <div
      className={`group flex items-center gap-3 px-3 py-2 rounded-lg border transition ${
        item.isNew
          ? 'bg-cream-50 border-cream-300'
          : 'bg-white border-cream-200 hover:border-cream-400'
      }`}
    >
      <span
        className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 bg-cream-200 text-ink-700 rounded shrink-0 font-medium"
        title={item.category}
      >
        {catLabel}
      </span>
      {item.isNew ? (
        <span
          className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 bg-claude-orange/10 text-claude-orange rounded shrink-0 font-medium"
          title="今天新增"
        >
          新
        </span>
      ) : (
        <span
          className="text-[10px] text-ink-400 shrink-0"
          title="本日有更新"
        >
          更新
        </span>
      )}
      <code className="text-xs text-ink-800 font-mono shrink-0 truncate max-w-[140px]">
        {item.key}
      </code>
      <span className="text-ink-300 shrink-0">=</span>
      <span className="flex-1 text-sm text-ink-700 truncate" title={item.value}>
        {item.value}
      </span>
      <span className="text-[10px] text-ink-400 shrink-0">
        {new Date(item.updatedAt).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
        })}
      </span>
      <button
        type="button"
        onClick={() => onDelete(item.id)}
        aria-label="删除此条记忆"
        className="opacity-0 group-hover:opacity-100 text-xs text-ink-400 hover:text-red-600 transition shrink-0"
      >
        ✕
      </button>
    </div>
  );
}

function EmptyState({ category }: { category: string }) {
  return (
    <div className="py-12 text-center text-sm text-ink-400 bg-cream-50 rounded-xl">
      所选时间范围内没有 {category ? `「${CATEGORIES.find((c) => c.value === category)?.label}」类的` : ''}记忆。
      <br />
      <span className="text-xs">
        提示：在对话中告诉 agent 「记住我的品牌是 XX」，下次刷新就会出现在这里。
      </span>
    </div>
  );
}

function formatBucketDate(date: string): string {
  const d = new Date(date + 'T00:00:00');
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (isSameDay(d, today)) return '今天';
  if (isSameDay(d, yesterday)) return '昨天';
  return d.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  });
}

// ─────────────── Consolidation widget (preserved from old page) ───────────────

function ConsolidationWidget({ onApplied }: { onApplied: () => void }) {
  const [busy, setBusy] = useState(false);
  const [extracted, setExtracted] = useState<Extracted[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);

  const preview = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.consolidateMemoryPreview();
      setExtracted(r.extracted);
      const auto = new Set<number>();
      r.extracted.forEach((m, i) => {
        if (!m.alreadyExists && m.confidence >= 0.8) auto.add(i);
      });
      setPicked(auto);
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!extracted || picked.size === 0) return;
    setBusy(true);
    setMsg(null);
    try {
      const picks = Array.from(picked).map((i) => extracted[i]);
      const r = await api.consolidateMemoryApply(picks);
      toast.success(`已保存 ${r.added} 条${r.skipped > 0 ? ` (${r.skipped} 条跳过)` : ''}`);
      setExtracted(null);
      setPicked(new Set());
      onApplied();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-cream-50 border border-cream-400 rounded-2xl p-6 mb-6">
      <div className="flex items-start justify-between mb-3">
        <div>
          <h2 className="font-serif text-lg text-ink-900">
            自动从最近对话提取
          </h2>
          <p className="text-xs text-ink-500 mt-1">
            Haiku 扫描你最近 24h 的对话，找出值得记住的品牌 / 市场 / 偏好。
          </p>
        </div>
        {!extracted && (
          <button
            type="button"
            onClick={preview}
            disabled={busy}
            className="px-3 py-1.5 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg disabled:opacity-50 transition"
          >
            {busy ? '扫描中…' : '生成候选'}
          </button>
        )}
      </div>

      {msg && <div className="text-sm text-claude-orange mt-2">{msg}</div>}

      {extracted && extracted.length === 0 && (
        <div className="text-sm text-ink-500 mt-2">
          最近对话里没找到值得记的事 —— 多聊点你的品牌、市场再试。
        </div>
      )}

      {extracted && extracted.length > 0 && (
        <>
          <div className="text-xs text-ink-500 mb-2">
            勾选要保存的（已默认勾选高置信度的）
          </div>
          <div className="space-y-1.5 max-h-96 overflow-y-auto">
            {extracted.map((m, i) => {
              const isPicked = picked.has(i);
              const conf = (m.confidence * 100).toFixed(0);
              return (
                <label
                  key={i}
                  className={`flex items-center gap-3 px-3 py-2 rounded border cursor-pointer transition ${
                    m.alreadyExists
                      ? 'bg-cream-100 border-cream-300 opacity-60'
                      : isPicked
                      ? 'bg-white border-claude-orange/40 ring-1 ring-claude-orange/30'
                      : 'bg-white border-cream-300 hover:border-claude-orange/40'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isPicked}
                    disabled={m.alreadyExists}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(i);
                      else next.delete(i);
                      setPicked(next);
                    }}
                    className="accent-claude-orange"
                  />
                  <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 bg-cream-200 text-ink-600 rounded font-medium">
                    {CATEGORIES.find((c) => c.value === m.category)?.label ?? m.category}
                  </span>
                  <code className="text-sm text-ink-800 font-mono">{m.key}</code>
                  <span className="text-ink-400">=</span>
                  <span className="flex-1 text-sm text-ink-700 truncate">{m.value}</span>
                  <span
                    className={`text-xs ${
                      m.confidence >= 0.85
                        ? 'text-emerald-700'
                        : m.confidence >= 0.7
                        ? 'text-amber-700'
                        : 'text-ink-400'
                    }`}
                  >
                    {conf}%
                  </span>
                  {m.alreadyExists && (
                    <span className="text-xs text-ink-400">已存在</span>
                  )}
                </label>
              );
            })}
          </div>
          <div className="mt-3 flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                setExtracted(null);
                setPicked(new Set());
              }}
              className="text-xs text-ink-500 hover:text-ink-900"
            >
              取消
            </button>
            <button
              type="button"
              onClick={apply}
              disabled={busy || picked.size === 0}
              className="px-3 py-1.5 bg-claude-orange hover:bg-claude-orange/90 text-white text-sm rounded-lg disabled:opacity-50 transition"
            >
              保存 {picked.size} 条
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─────────────── Blacklist panel (preserved from old page) ───────────────

function BlacklistPanel() {
  const [rows, setRows] = useState<
    Array<{ key: string; reason: string | null; createdAt: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await api.listMemoryBlacklist();
      setRows(r as any);
    } catch (error) {
      setLoadError(friendlyError(error));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (loading) return null;
  if (loadError) return <div className="mb-6"><LoadError title="记忆屏蔽列表加载失败" message={loadError} onRetry={() => void refresh()} /></div>;
  if (rows.length === 0) return null;

  const remove = async (key: string) => {
    try {
      await api.removeMemoryBlacklist(key);
      toast.success('已取消屏蔽');
      refresh();
    } catch (e: any) {
      toast.error(e.message ?? '操作失败');
    }
  };

  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-6 mb-6">
      <h2 className="font-serif text-lg text-ink-900 mb-1">已拒绝的 keys</h2>
      <p className="text-xs text-ink-500 mb-3">
        这些 key 不会再被自动记忆提取。点击 ✕ 取消屏蔽。
      </p>
      <div className="flex flex-wrap gap-2">
        {rows.map((r) => (
          <span
            key={r.key}
            className="inline-flex items-center gap-1.5 px-2 py-1 bg-cream-100 border border-cream-300 rounded-md text-xs"
            title={r.reason ?? `屏蔽于 ${fmtDateTime(r.createdAt)}`}
          >
            <code className="font-mono">{r.key}</code>
            <button
              type="button"
              onClick={() => remove(r.key)}
              aria-label={`取消屏蔽 ${r.key}`}
              className="text-ink-400 hover:text-red-600"
            >
              ✕
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
