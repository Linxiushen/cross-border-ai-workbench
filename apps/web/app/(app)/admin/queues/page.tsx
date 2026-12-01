'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { EmptyState, EmptyInbox } from '@/components/ui/empty-state';
import { SkeletonKpiStrip, SkeletonTable } from '@/components/ui/skeleton';

type Stats = {
  by_status?: Record<string, number>;
  total?: number;
  oldest_queued?: { id: string; type: string; createdAt: string } | null;
  oldest_in_progress?: { id: string; type: string; startedAt: string } | null;
} & Record<string, any>;

type DeadJob = {
  id: string;
  type: string;
  status: string;
  errorMessage?: string | null;
  attempts?: number;
  createdAt?: string;
  finishedAt?: string;
} & Record<string, any>;

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

async function post(path: string): Promise<Response | null> {
  try {
    return await fetch(path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}` },
    });
  } catch {
    return null;
  }
}

export default function QueuesPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [dead, setDead] = useState<DeadJob[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, d] = await Promise.all([
      fetchJson<Stats>(`/api/v1/admin/queue/stats`),
      fetchJson<DeadJob[]>(`/api/v1/admin/queue/dead`),
    ]);
    setStats(s);
    setDead(Array.isArray(d) ? d : (d as any)?.items ?? null);
    setLoading(false);
    if (!s && !d) toast.error('队列数据加载失败');
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const replay = async (id: string) => {
    setBusy(id);
    const r = await post(`/api/v1/admin/queue/replay/${encodeURIComponent(id)}`);
    setBusy(null);
    if (r?.ok) {
      toast.success('已重放');
      load();
    } else {
      toast.error('重放失败');
    }
  };

  const replayAll = async () => {
    setBusy('replay-all');
    const r = await post(`/api/v1/admin/queue/replay-dead`);
    setBusy(null);
    if (r?.ok) {
      toast.success('全部重放已触发');
      load();
    } else {
      toast.error('重放失败');
    }
  };

  const reclaim = async () => {
    setBusy('reclaim');
    const r = await post(`/api/v1/admin/queue/reclaim-stuck`);
    setBusy(null);
    if (r?.ok) {
      toast.success('已回收卡住的任务');
      load();
    } else {
      toast.error('回收失败');
    }
  };

  const purge = async () => {
    if (!confirm('确定清理 30 天以上完成的任务?')) return;
    setBusy('purge');
    const r = await post(`/api/v1/admin/queue/purge-old`);
    setBusy(null);
    if (r?.ok) {
      toast.success('已清理');
      load();
    } else {
      toast.error('清理失败');
    }
  };

  const byStatus = stats?.by_status ?? {};
  const order = ['queued', 'in_progress', 'completed', 'failed', 'dead'] as const;

  return (
    <main className="px-6 sm:px-10 py-12 max-w-7xl mx-auto">
      <div className="mb-8 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div>
          <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange font-medium mb-1">
            ADMIN · QUEUES
          </div>
          <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">任务队列控制台</h1>
          <p className="text-sm text-ink-500 mt-2">
            实时状态分布 · 死信回放 · 卡住回收 · 历史清理
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={reclaim}
            disabled={!!busy}
            className="px-3 py-2 text-sm font-medium rounded-lg border border-cream-400 bg-white hover:border-ink-400 hover:bg-cream-50 disabled:opacity-50"
          >
            {busy === 'reclaim' ? '回收中…' : '回收卡住任务'}
          </button>
          <button
            onClick={purge}
            disabled={!!busy}
            className="px-3 py-2 text-sm font-medium rounded-lg border border-cream-400 bg-white hover:border-ink-400 hover:bg-cream-50 disabled:opacity-50"
          >
            {busy === 'purge' ? '清理中…' : '清理 30d 前历史'}
          </button>
          <button
            onClick={load}
            className="px-3 py-2 text-sm font-medium rounded-lg border border-cream-400 bg-white hover:border-ink-400 hover:bg-cream-50"
          >
            ↻ 刷新
          </button>
        </div>
      </div>

      {loading && !stats ? (
        <div className="mb-8">
          <SkeletonKpiStrip count={5} />
        </div>
      ) : (
        <section className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-8" aria-label="状态分布">
          {order.map((k) => (
            <StatusTile key={k} label={k} value={byStatus[k] ?? 0} />
          ))}
        </section>
      )}

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-8">
        <Card title="最早 queued" hint="超过 5 分钟说明 worker 拥堵">
          {stats?.oldest_queued ? (
            <div className="space-y-1 text-sm">
              <div>
                <span className="text-ink-500">type: </span>
                <span className="font-mono text-xs">{stats.oldest_queued.type}</span>
              </div>
              <div>
                <span className="text-ink-500">id: </span>
                <span className="font-mono text-[11px]">{stats.oldest_queued.id}</span>
              </div>
              <div className="text-ink-400 text-xs">
                createdAt: {new Date(stats.oldest_queued.createdAt).toLocaleString()}
              </div>
            </div>
          ) : (
            <div className="text-sm text-ink-400">无积压 queued 任务 🎉</div>
          )}
        </Card>
        <Card title="最早 in-progress" hint="超过 30 分钟可能是 worker 死锁">
          {stats?.oldest_in_progress ? (
            <div className="space-y-1 text-sm">
              <div>
                <span className="text-ink-500">type: </span>
                <span className="font-mono text-xs">{stats.oldest_in_progress.type}</span>
              </div>
              <div>
                <span className="text-ink-500">id: </span>
                <span className="font-mono text-[11px]">{stats.oldest_in_progress.id}</span>
              </div>
              <div className="text-ink-400 text-xs">
                startedAt: {new Date(stats.oldest_in_progress.startedAt).toLocaleString()}
              </div>
            </div>
          ) : (
            <div className="text-sm text-ink-400">无 in-progress 任务</div>
          )}
        </Card>
      </section>

      <section className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-cream-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-serif text-lg text-ink-900 tracking-tightish">死信队列</h2>
            <div className="text-xs text-ink-500 mt-0.5">
              {dead ? `${dead.length} 条` : loading ? '加载中…' : '0 条'} · 超过 max-attempts 仍失败的任务
            </div>
          </div>
          {dead && dead.length > 0 && (
            <button
              onClick={replayAll}
              disabled={!!busy}
              className="px-3 py-2 text-sm font-medium rounded-lg bg-ink-900 text-cream-50 hover:bg-ink-800 disabled:opacity-50"
            >
              {busy === 'replay-all' ? '重放中…' : `全部重放 (${dead.length})`}
            </button>
          )}
        </div>
        {dead && dead.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-cream-100 text-ink-500">
                <tr>
                  <th scope="col" className="text-left px-4 py-2 font-medium">type</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">id</th>
                  <th scope="col" className="text-right px-4 py-2 font-medium">attempts</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">finishedAt</th>
                  <th scope="col" className="text-left px-4 py-2 font-medium">error</th>
                  <th scope="col" className="text-right px-4 py-2 font-medium">action</th>
                </tr>
              </thead>
              <tbody>
                {dead.map((j) => (
                  <tr key={j.id} className="border-t border-cream-200 hover:bg-cream-50/40">
                    <td className="px-4 py-2 font-mono text-[11px]">{j.type}</td>
                    <td className="px-4 py-2 font-mono text-[10px] text-ink-500">{j.id.slice(0, 12)}…</td>
                    <td className="px-4 py-2 text-right tabular-nums">{j.attempts ?? '—'}</td>
                    <td className="px-4 py-2 text-ink-500 text-[11px]">
                      {j.finishedAt ? new Date(j.finishedAt).toLocaleString() : '—'}
                    </td>
                    <td className="px-4 py-2 max-w-md truncate text-red-700 text-[11px]" title={j.errorMessage ?? ''}>
                      {j.errorMessage ?? '—'}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <button
                        onClick={() => replay(j.id)}
                        disabled={busy === j.id}
                        className="px-2 py-1 text-[11px] font-medium rounded border border-cream-400 bg-white hover:bg-claude-50 hover:border-claude-300 disabled:opacity-50"
                      >
                        {busy === j.id ? '…' : '重放'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : loading ? (
          <div className="p-4">
            <SkeletonTable rows={4} cols={5} />
          </div>
        ) : (
          <EmptyState
            icon={<EmptyInbox />}
            title="死信队列为空"
            description="所有任务都已成功完成,或仍在重试范围内。系统状态良好。"
          />
        )}
      </section>
    </main>
  );
}

function StatusTile({ label, value }: { label: string; value: number }) {
  const tone: Record<string, string> = {
    queued: 'text-amber-700 bg-amber-50 border-amber-200',
    in_progress: 'text-blue-700 bg-blue-50 border-blue-200',
    completed: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    failed: 'text-red-700 bg-red-50 border-red-200',
    dead: 'text-ink-700 bg-cream-200 border-cream-400',
  };
  return (
    <div className={`rounded-xl border p-3 ${tone[label] ?? 'bg-white border-cream-400'}`}>
      <div className="text-[10px] uppercase tracking-eyebrow font-medium opacity-80">{label.replace('_', ' ')}</div>
      <div className="mt-1 font-serif text-2xl tracking-tightish tabular-nums">{value}</div>
    </div>
  );
}

function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl p-5">
      <div className="flex items-baseline justify-between mb-3">
        <h2 className="font-serif text-base text-ink-900 tracking-tightish">{title}</h2>
        {hint && <span className="text-[10px] text-ink-400">{hint}</span>}
      </div>
      {children}
    </div>
  );
}
