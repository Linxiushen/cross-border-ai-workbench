'use client';

/**
 * AuditTable — reusable table for /admin/audit and any future tenant-scoped
 * audit views. Renders rows + status pill + click-to-drilldown.
 *
 * Intentionally headless about data fetching: the caller passes rows and a
 * `onRowClick` callback. Filter bar lives in the page, not here.
 */

import { ReactNode } from 'react';

export type AuditRow = {
  id: string;
  tenantId: string | null;
  userId: string | null;
  userEmail: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  status: number;
  ip: string | null;
  userAgent: string | null;
  traceId: string | null;
  metadata: unknown;
  createdAt: string; // ISO
};

export function AuditTable({
  rows,
  loading,
  emptyHint,
  onRowClick,
  highlightedId,
}: {
  rows: AuditRow[];
  loading?: boolean;
  emptyHint?: ReactNode;
  onRowClick?: (row: AuditRow) => void;
  highlightedId?: string | null;
}) {
  if (loading && rows.length === 0) {
    return <AuditTableSkeleton />;
  }
  if (!loading && rows.length === 0) {
    return (
      <div className="bg-white border border-cream-400 rounded-2xl p-10 text-center">
        <div className="text-4xl mb-3" aria-hidden>•</div>
        <div className="font-serif text-base text-ink-900 mb-1">没有匹配的事件</div>
        <div className="text-xs text-ink-500">
          {emptyHint ?? '调整筛选条件或扩大时间范围后再试。'}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-cream-50 text-[11px] uppercase tracking-eyebrow text-ink-500">
            <tr>
              <Th>时间</Th>
              <Th>动作</Th>
              <Th>资源</Th>
              <Th>用户</Th>
              <Th>租户</Th>
              <Th>状态</Th>
              <Th>追踪</Th>
              <Th className="text-right pr-4">详情</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isHi = highlightedId === r.id;
              return (
                <tr
                  key={r.id}
                  onClick={() => onRowClick?.(r)}
                  className={[
                    'border-t border-cream-200 cursor-pointer transition-colors',
                    isHi ? 'bg-claude-50' : 'hover:bg-cream-50',
                  ].join(' ')}
                >
                  <Td className="whitespace-nowrap text-ink-600 font-mono text-[11px]">
                    {formatTs(r.createdAt)}
                  </Td>
                  <Td className="font-mono text-[12px] text-ink-800">
                    <ActionTag action={r.action} />
                  </Td>
                  <Td className="text-ink-700">
                    {r.resource ? (
                      <span className="inline-flex items-center gap-1">
                        <span>{r.resource}</span>
                        {r.resourceId && (
                          <span className="text-ink-400 font-mono text-[11px]">
                            #{short(r.resourceId)}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-ink-300">—</span>
                    )}
                  </Td>
                  <Td className="text-ink-700">
                    {r.userEmail ?? (r.userId ? <span className="font-mono text-[11px]">{short(r.userId)}</span> : <span className="text-ink-300">—</span>)}
                  </Td>
                  <Td className="text-ink-500 font-mono text-[11px]">
                    {r.tenantId ? short(r.tenantId) : <span className="text-ink-300">—</span>}
                  </Td>
                  <Td>
                    <StatusPill status={r.status} />
                  </Td>
                  <Td className="text-ink-400 font-mono text-[11px]">
                    {r.traceId ? short(r.traceId) : '—'}
                  </Td>
                  <Td className="text-right pr-4">
                    <span className="text-claude-orange text-xs hover:underline">查看 →</span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {loading && rows.length > 0 && (
        <div className="px-4 py-2 text-[11px] text-ink-400 border-t border-cream-200 bg-cream-50">
          加载更多…
        </div>
      )}
    </div>
  );
}

function Th({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <th
      className={['text-left font-medium px-3 py-2.5', className].filter(Boolean).join(' ')}
    >
      {children}
    </th>
  );
}

function Td({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <td className={['px-3 py-2 align-middle', className].filter(Boolean).join(' ')}>
      {children}
    </td>
  );
}

function StatusPill({ status }: { status: number }) {
  let cls = 'bg-cream-100 text-ink-500 border-cream-400';
  let label = String(status);
  if (status >= 200 && status < 300) {
    cls = 'bg-emerald-50 text-emerald-700 border-emerald-200';
  } else if (status >= 300 && status < 400) {
    cls = 'bg-sky-50 text-sky-700 border-sky-200';
  } else if (status >= 400 && status < 500) {
    cls = 'bg-amber-50 text-amber-700 border-amber-200';
  } else if (status >= 500) {
    cls = 'bg-rose-50 text-rose-700 border-rose-200';
  } else if (status === 0) {
    label = 'n/a';
  }
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-[11px] rounded-full border font-mono ${cls}`}
    >
      {label}
    </span>
  );
}

function ActionTag({ action }: { action: string }) {
  // Color-code by namespace (token before the first ".")
  const ns = action.includes('.') ? action.split('.')[0] : action;
  const palette = paletteForNamespace(ns);
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: palette }}
        aria-hidden
      />
      <span>{action}</span>
    </span>
  );
}

function paletteForNamespace(ns: string): string {
  // stable pseudo-hash → small fixed palette
  const palette = [
    '#CC785C', // claude-orange
    '#4D6BFE', // deepseek blue
    '#10A37F', // openai teal
    '#FF9900', // amazon orange
    '#000000', // ink
    '#A8451A', // keepa rust
    '#635BFF', // stripe violet
    '#0F4C81', // shipstation navy
    '#E62E04', // aliexpress red
  ];
  let h = 0;
  for (let i = 0; i < ns.length; i++) h = (h * 31 + ns.charCodeAt(i)) | 0;
  return palette[Math.abs(h) % palette.length];
}

function short(id: string): string {
  if (id.length <= 8) return id;
  return id.slice(0, 8);
}

function formatTs(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toISOString().replace('T', ' ').slice(0, 19);
  } catch {
    return iso;
  }
}

function AuditTableSkeleton() {
  return (
    <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-cream-50 text-[11px] uppercase tracking-eyebrow text-ink-500">
            <tr>
              {['时间', '动作', '资源', '用户', '租户', '状态', '追踪', ''].map((h) => (
                <th key={h} className="text-left font-medium px-3 py-2.5">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 8 }).map((_, i) => (
              <tr key={i} className="border-t border-cream-200 animate-pulse">
                {Array.from({ length: 8 }).map((__, j) => (
                  <td key={j} className="px-3 py-3">
                    <div className="h-3 bg-cream-100 rounded" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
