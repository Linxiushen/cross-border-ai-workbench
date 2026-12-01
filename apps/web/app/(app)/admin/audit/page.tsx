'use client';

/**
 * /admin/audit — Audit Log Explorer
 *
 * Sticky filter bar (actor / action / resource / date range) + paginated
 * table + drawer for full event detail + CSV download.
 *
 * Tokens: cream/ink/claude-orange (no raw hex outside helpers).
 * Auth: AdminGuard on the backend; the page calls 403-aware fetch.
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { AuditTable, AuditRow } from '@/components/admin/audit-table';

const API = '/api/v1/admin/audit';

type Filters = {
  actor: string;
  action: string;
  resource: string;
  since: string; // YYYY-MM-DD
  until: string; // YYYY-MM-DD
};

const EMPTY: Filters = { actor: '', action: '', resource: '', since: '', until: '' };

type Stat = { action: string; count: number };

async function fetchJson<T>(path: string): Promise<T | null> {
  const token = getToken();
  if (!token) return null;
  try {
    const r = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 403) {
      toast.error('需要管理员权限');
      return null;
    }
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

export default function AdminAuditPage() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const params = useSearchParams();

  // Filters seeded from URL so links are shareable
  const [filters, setFilters] = useState<Filters>(() => readFromUrl(params));
  const [applied, setApplied] = useState<Filters>(filters);

  const [rows, setRows] = useState<AuditRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<Stat[] | null>(null);
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const [statsDays, setStatsDays] = useState<7 | 30>(7);

  const reqIdRef = useRef(0);

  // Build query string for API + URL state
  const queryString = useCallback(
    (extras: Record<string, string | undefined> = {}) => {
      const q = new URLSearchParams();
      if (applied.actor) q.set('actor', applied.actor);
      if (applied.action) q.set('action', applied.action);
      if (applied.resource) q.set('resource', applied.resource);
      if (applied.since) q.set('since', toISO(applied.since, 'start'));
      if (applied.until) q.set('until', toISO(applied.until, 'end'));
      for (const [k, v] of Object.entries(extras)) {
        if (v !== undefined) q.set(k, v);
      }
      return q.toString();
    },
    [applied],
  );

  const load = useCallback(
    async (mode: 'reset' | 'append', cursorArg?: string | null) => {
      const me = ++reqIdRef.current;
      setLoading(true);
      const extras: Record<string, string | undefined> = { limit: '50' };
      if (mode === 'append' && cursorArg) extras.cursor = cursorArg;
      const qs = queryString(extras);
      const data = await fetchJson<{ items: AuditRow[]; nextCursor: string | null }>(
        `${API}?${qs}`,
      );
      if (me !== reqIdRef.current) return; // stale
      if (!data) {
        setLoading(false);
        toast.error('加载失败');
        return;
      }
      setRows((prev) => (mode === 'reset' ? data.items : [...prev, ...data.items]));
      setNextCursor(data.nextCursor);
      setLoading(false);
    },
    [queryString],
  );

  // Reload when applied filters change
  useEffect(() => {
    load('reset');
    // Sync URL (replace, no scroll)
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(applied)) {
      if (v) qs.set(k, v);
    }
    const target = qs.toString() ? `/admin/audit?${qs.toString()}` : '/admin/audit';
    router.replace(target, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied]);

  // Stats — refresh when window changes
  useEffect(() => {
    (async () => {
      const data = await fetchJson<{ days: number; total: number; rows: Stat[] }>(
        `${API}/stats?days=${statsDays}`,
      );
      if (data) setStats(data.rows);
    })();
  }, [statsDays]);

  // CSV download — opens authenticated blob link
  const onDownloadCsv = useCallback(async () => {
    const token = getToken();
    if (!token) {
      toast.error('请先登录');
      return;
    }
    const qs = queryString({ format: 'csv' });
    try {
      toast.info('正在生成 CSV…');
      const r = await fetch(`${API}/export?${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) {
        toast.error(r.status === 403 ? '需要管理员权限' : `导出失败 (${r.status})`);
        return;
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filenameFromHeaders(r.headers) || `audit-log-${nowSlug()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('CSV 已下载');
    } catch (e: any) {
      toast.error(e?.message ?? '导出失败');
    }
  }, [queryString]);

  // Top actions surfaced in stats — clickable filter chips
  const topActions = useMemo(() => (stats ? stats.slice(0, 8) : []), [stats]);

  const onApply = () => setApplied(filters);
  const onClear = () => {
    setFilters(EMPTY);
    setApplied(EMPTY);
  };

  return (
    <main className="mx-auto w-full min-w-0 max-w-7xl px-4 py-6 sm:px-7 sm:py-7 xl:px-9 xl:py-8">
      {/* Header */}
      <div className="mb-7">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Admin · Audit
        </div>
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div>
            <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">审计日志</h1>
            <p className="text-ink-500 mt-2 text-sm leading-relaxed">
              跨租户聚合所有用户操作 · 按行为者 / 动作 / 资源 / 时间筛选 · 钻取至单条事件
            </p>
          </div>
          <button
            type="button"
            onClick={onDownloadCsv}
            className="inline-flex items-center gap-2 px-4 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-sm rounded-lg font-medium"
          >
            <span aria-hidden>⤓</span>
            <span>下载 CSV</span>
          </button>
        </div>
      </div>

      {/* Stats strip */}
      <section className="mb-6 bg-cream-50 border border-cream-300 rounded-2xl p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs font-medium text-ink-700">
            最近 {statsDays} 天的动作分布
          </div>
          <div className="inline-flex rounded-lg border border-cream-400 overflow-hidden">
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                onClick={() => setStatsDays(d)}
                className={[
                  'px-3 py-1 text-xs',
                  statsDays === d
                    ? 'bg-ink-900 text-cream-50'
                    : 'bg-white text-ink-600 hover:bg-cream-100',
                ].join(' ')}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>
        {!stats ? (
          <div className="text-xs text-ink-400">统计加载中…</div>
        ) : topActions.length === 0 ? (
          <div className="text-xs text-ink-400">这段时间内还没有审计事件</div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {topActions.map((s) => (
              <button
                key={s.action}
                onClick={() => {
                  setFilters((f) => ({ ...f, action: s.action }));
                  setApplied((a) => ({ ...a, action: s.action }));
                }}
                className={[
                  'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-mono',
                  applied.action === s.action
                    ? 'bg-ink-900 text-cream-50 border-ink-900'
                    : 'bg-white border-cream-400 text-ink-700 hover:border-ink-300',
                ].join(' ')}
                title={`筛选动作 = ${s.action}`}
              >
                <span>{s.action}</span>
                <span
                  className={
                    applied.action === s.action
                      ? 'text-cream-200 opacity-90'
                      : 'text-ink-400'
                  }
                >
                  {s.count}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Sticky filter bar */}
      <section className="sticky top-0 z-10 -mx-2 px-2 py-3 bg-cream-50/95 backdrop-blur border-y border-cream-300 mb-5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onApply();
          }}
          className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end"
        >
          <Field label="行为者(邮箱或 userId)" className="md:col-span-3">
            <input
              value={filters.actor}
              onChange={(e) => setFilters((f) => ({ ...f, actor: e.target.value }))}
              placeholder="user@example.com"
              className={INPUT_CLS}
            />
          </Field>
          <Field label="动作" className="md:col-span-2">
            <input
              value={filters.action}
              onChange={(e) => setFilters((f) => ({ ...f, action: e.target.value }))}
              placeholder="e.g. invoice.paid"
              className={INPUT_CLS}
            />
          </Field>
          <Field label="资源类型" className="md:col-span-2">
            <input
              value={filters.resource}
              onChange={(e) => setFilters((f) => ({ ...f, resource: e.target.value }))}
              placeholder="invoice / order / agent"
              className={INPUT_CLS}
            />
          </Field>
          <Field label="开始" className="md:col-span-2">
            <input
              type="date"
              value={filters.since}
              onChange={(e) => setFilters((f) => ({ ...f, since: e.target.value }))}
              className={INPUT_CLS}
            />
          </Field>
          <Field label="结束" className="md:col-span-2">
            <input
              type="date"
              value={filters.until}
              onChange={(e) => setFilters((f) => ({ ...f, until: e.target.value }))}
              className={INPUT_CLS}
            />
          </Field>
          <div className="md:col-span-1 flex gap-1 justify-end">
            <button
              type="submit"
              className="px-3 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 text-xs rounded-lg font-medium whitespace-nowrap"
            >
              应用
            </button>
            <button
              type="button"
              onClick={onClear}
              className="px-2 py-2 bg-white border border-cream-400 hover:border-ink-300 text-ink-600 text-xs rounded-lg"
              title="清除全部筛选"
            >
              清
            </button>
          </div>
        </form>

        {/* Quick range presets */}
        <div className="mt-2 flex items-center gap-2 text-[11px] text-ink-500">
          <span>快捷:</span>
          {[
            { label: '今日', days: 1 },
            { label: '7 天', days: 7 },
            { label: '30 天', days: 30 },
          ].map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                const since = new Date(Date.now() - p.days * 86400_000);
                const next: Filters = {
                  ...filters,
                  since: since.toISOString().slice(0, 10),
                  until: '',
                };
                setFilters(next);
                setApplied(next);
              }}
              className="px-2 py-0.5 rounded border border-cream-300 bg-white hover:border-ink-300"
            >
              {p.label}
            </button>
          ))}
          <span className="text-ink-300 ml-2">
            {summarizeFilters(applied)}
          </span>
        </div>
      </section>

      {/* Table */}
      <AuditTable
        rows={rows}
        loading={loading}
        onRowClick={(r) => setSelected(r)}
        highlightedId={selected?.id ?? null}
      />

      {/* Load more */}
      {nextCursor && (
        <div className="mt-5 flex justify-center">
          <button
            type="button"
            disabled={loading}
            onClick={() => load('append', nextCursor)}
            className="px-4 py-2 bg-white border border-cream-400 hover:border-ink-300 text-sm text-ink-700 rounded-lg disabled:opacity-50"
          >
            {loading ? '加载中…' : '加载更多 50 条'}
          </button>
        </div>
      )}

      {/* Drawer */}
      {selected && (
        <Drawer event={selected} onClose={() => setSelected(null)} />
      )}
    </main>
  );
}

/* ──────────────── helpers / sub-components ──────────────── */

const INPUT_CLS =
  'w-full px-3 py-2 bg-white border border-cream-400 rounded-lg text-xs text-ink-800 placeholder:text-ink-400 focus:outline-none focus:border-claude-400 focus:shadow-ringClaude';

function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={['block', className].filter(Boolean).join(' ')}>
      <span className="block text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}

function Drawer({
  event,
  onClose,
}: {
  event: AuditRow;
  onClose: () => void;
}) {
  // Close on Esc
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50">
      {/* backdrop */}
      <div
        className="absolute inset-0 bg-ink-900/30 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden
      />
      {/* panel */}
      <aside
        className="absolute right-0 top-0 h-full w-full max-w-xl bg-cream-50 border-l border-cream-300 shadow-lift flex flex-col"
        role="dialog"
        aria-modal="true"
      >
        <header className="px-5 py-4 border-b border-cream-300 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-claude-orange mb-0.5">
              Event #{event.id}
            </div>
            <h2 className="font-serif text-lg text-ink-900 truncate">{event.action}</h2>
            <div className="text-[11px] text-ink-500 font-mono mt-0.5">
              {new Date(event.createdAt).toISOString()}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-ink-500 hover:text-ink-900 px-2 py-1 rounded"
            aria-label="关闭"
          >
            ✕
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <KvBlock
            title="主体"
            rows={[
              ['用户', event.userEmail || event.userId || '—'],
              ['userId', event.userId || '—'],
              ['租户', event.tenantId || '—'],
            ]}
          />
          <KvBlock
            title="资源"
            rows={[
              ['类型', event.resource || '—'],
              ['ID', event.resourceId || '—'],
            ]}
          />
          <KvBlock
            title="请求"
            rows={[
              ['HTTP 状态', String(event.status)],
              ['IP', event.ip || '—'],
              ['UserAgent', event.userAgent || '—'],
              ['Trace', event.traceId || '—'],
            ]}
          />
          <div>
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
              Metadata
            </div>
            <pre className="bg-white border border-cream-300 rounded-lg p-3 text-[11px] text-ink-800 overflow-x-auto font-mono">
              {event.metadata
                ? JSON.stringify(event.metadata, null, 2)
                : '— (无附加数据)'}
            </pre>
          </div>

          {/* Quick links */}
          <div className="flex flex-wrap gap-2 pt-2">
            {event.traceId && (
              <a
                href={`/traces?traceId=${encodeURIComponent(event.traceId)}`}
                className="text-[11px] px-2.5 py-1 bg-white border border-cream-400 rounded-full hover:border-ink-300 text-ink-700"
              >
                打开 Trace →
              </a>
            )}
            {event.userId && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(event.userId!);
                  toast.success('userId 已复制');
                }}
                className="text-[11px] px-2.5 py-1 bg-white border border-cream-400 rounded-full hover:border-ink-300 text-ink-700"
              >
                复制 userId
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(JSON.stringify(event, null, 2));
                toast.success('事件 JSON 已复制');
              }}
              className="text-[11px] px-2.5 py-1 bg-white border border-cream-400 rounded-full hover:border-ink-300 text-ink-700"
            >
              复制 JSON
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}

function KvBlock({
  title,
  rows,
}: {
  title: string;
  rows: Array<[string, string]>;
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 mb-1">
        {title}
      </div>
      <dl className="bg-white border border-cream-300 rounded-lg divide-y divide-cream-200">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-start gap-3 px-3 py-2">
            <dt className="w-24 shrink-0 text-[11px] text-ink-500">{k}</dt>
            <dd className="text-xs text-ink-800 font-mono break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/* ──────────────── pure helpers ──────────────── */

function readFromUrl(p: URLSearchParams | ReturnType<typeof useSearchParams>): Filters {
  return {
    actor: p.get('actor') ?? '',
    action: p.get('action') ?? '',
    resource: p.get('resource') ?? '',
    since: p.get('since') ?? '',
    until: p.get('until') ?? '',
  };
}

function toISO(yyyyMmDd: string, edge: 'start' | 'end'): string {
  // <input type="date"> gives YYYY-MM-DD with no tz. Snap to UTC bounds so the
  // server-side `gte`/`lte` is well-defined regardless of viewer locale.
  const time = edge === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
  return `${yyyyMmDd}${time}`;
}

function summarizeFilters(f: Filters): string {
  const parts: string[] = [];
  if (f.actor) parts.push(`actor=${f.actor}`);
  if (f.action) parts.push(`action=${f.action}`);
  if (f.resource) parts.push(`resource=${f.resource}`);
  if (f.since) parts.push(`since=${f.since}`);
  if (f.until) parts.push(`until=${f.until}`);
  if (!parts.length) return '当前: 全部事件';
  return `当前: ${parts.join(' · ')}`;
}

function filenameFromHeaders(headers: Headers): string | null {
  const cd = headers.get('content-disposition');
  if (!cd) return null;
  const m = /filename="?([^";]+)"?/.exec(cd);
  return m?.[1] ?? null;
}

function nowSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
