'use client';

import { useMemo, useState } from 'react';

export type SpanLike = {
  id: string;
  toolName: string;
  inputJson: any;
  outputJson: any;
  durationMs: number | null;
  costUsd: number | null;
  status: 'running' | 'ok' | 'error' | string;
  startedAt: string;
  endedAt: string | null;
  errorMessage: string | null;
  parentSpanId: string | null;
};

/* ──────────────── typed-span helpers ──────────────── */

export function classifySpan(toolName: string): {
  kind: 'generation' | 'retrieval' | 'tool_call' | 'sub_agent' | 'guardrail' | 'db';
  icon: string;
  tint: string;
} {
  const n = (toolName ?? '').toLowerCase();
  if (n.includes('llm') || n.includes('chat') || n.includes('generate') || n.includes('claude') || n.includes('gpt'))
    return { kind: 'generation', icon: '✶', tint: 'text-violet-700 bg-violet-50 border-violet-200' };
  if (n.includes('search') || n.includes('retriev') || n.includes('rag') || n.includes('vector') || n.includes('embed'))
    return { kind: 'retrieval', icon: '⌕', tint: 'text-sky-700 bg-sky-50 border-sky-200' };
  if (n.includes('agent') || n.includes('sub'))
    return { kind: 'sub_agent', icon: '◆', tint: 'text-amber-700 bg-amber-50 border-amber-200' };
  if (n.includes('guard') || n.includes('moder') || n.includes('safety'))
    return { kind: 'guardrail', icon: '⛨', tint: 'text-rose-700 bg-rose-50 border-rose-200' };
  if (n.includes('db') || n.includes('sql') || n.includes('prisma') || n.includes('query'))
    return { kind: 'db', icon: '⛁', tint: 'text-emerald-700 bg-emerald-50 border-emerald-200' };
  return { kind: 'tool_call', icon: '▸', tint: 'text-ink-700 bg-cream-100 border-cream-300' };
}

function StatusDot({ status }: { status: string }) {
  const cls =
    status === 'ok' || status === 'done' || status === 'success'
      ? 'bg-emerald-500'
      : status === 'error' || status === 'failed'
      ? 'bg-red-500'
      : 'bg-amber-500 animate-pulse';
  return <span className={`inline-block h-1.5 w-1.5 rounded-full ${cls}`} aria-hidden />;
}

/* ──────────────── tree ──────────────── */

export function SpanTree({
  spans,
  selectedId,
  onSelect,
  maxDurationMs,
}: {
  spans: SpanLike[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  maxDurationMs: number;
}) {
  const { childrenOf, roots } = useMemo(() => {
    const m = new Map<string | null, SpanLike[]>();
    for (const s of spans) {
      const k = s.parentSpanId ?? null;
      const arr = m.get(k) ?? [];
      arr.push(s);
      m.set(k, arr);
    }
    const rootKeys = new Set(spans.map((s) => s.id));
    const rs: SpanLike[] = [];
    for (const s of spans) {
      if (!s.parentSpanId || !rootKeys.has(s.parentSpanId)) rs.push(s);
    }
    return { childrenOf: m, roots: rs.length ? rs : spans };
  }, [spans]);

  return (
    <div className="space-y-0.5">
      {roots.map((s) => (
        <SpanNode
          key={s.id}
          span={s}
          depth={0}
          childrenOf={childrenOf}
          selectedId={selectedId}
          onSelect={onSelect}
          maxDurationMs={maxDurationMs}
        />
      ))}
    </div>
  );
}

function SpanNode({
  span,
  depth,
  childrenOf,
  selectedId,
  onSelect,
  maxDurationMs,
}: {
  span: SpanLike;
  depth: number;
  childrenOf: Map<string | null, SpanLike[]>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  maxDurationMs: number;
}) {
  const [open, setOpen] = useState(depth < 1);
  const kids = childrenOf.get(span.id) ?? [];
  const hasKids = kids.length > 0;
  const cls = classifySpan(span.toolName);
  const active = selectedId === span.id;
  const widthPct =
    span.durationMs != null && maxDurationMs > 0
      ? Math.max(2, Math.round((span.durationMs / maxDurationMs) * 100))
      : 0;

  return (
    <div>
      <div
        className={`group rounded-md transition-colors ${
          active ? 'bg-claude-50 ring-1 ring-claude-orange/40' : 'hover:bg-cream-50'
        }`}
      >
        <button
          onClick={() => onSelect(span.id)}
          className="w-full text-left px-2 py-1.5 flex items-center gap-2"
          style={{ paddingLeft: 8 + depth * 16 }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpen((o) => !o);
            }}
            className="text-ink-400 text-[10px] w-3 flex-shrink-0"
            aria-label={open ? 'Collapse' : 'Expand'}
          >
            {hasKids ? (open ? '▾' : '▸') : '·'}
          </button>
          <span
            className={`inline-flex items-center justify-center h-4 w-4 rounded text-[10px] border ${cls.tint} flex-shrink-0`}
            title={cls.kind}
          >
            {cls.icon}
          </span>
          <span className="text-xs font-mono text-ink-800 truncate flex-1 min-w-0">
            {span.toolName}
          </span>
          <div className="hidden sm:block w-24 h-1.5 rounded-full bg-cream-200 overflow-hidden flex-shrink-0">
            <div
              className="h-full bg-claude-orange/60"
              style={{ width: `${widthPct}%` }}
              aria-hidden
            />
          </div>
          <StatusDot status={span.status} />
          <span className="text-[10px] text-ink-500 tabular-nums w-12 text-right flex-shrink-0">
            {span.durationMs != null ? `${span.durationMs}ms` : '…'}
          </span>
          <span className="text-[10px] text-ink-400 tabular-nums w-14 text-right flex-shrink-0">
            {span.costUsd != null ? `$${span.costUsd.toFixed(4)}` : '—'}
          </span>
        </button>
      </div>
      {open &&
        kids.map((k) => (
          <SpanNode
            key={k.id}
            span={k}
            depth={depth + 1}
            childrenOf={childrenOf}
            selectedId={selectedId}
            onSelect={onSelect}
            maxDurationMs={maxDurationMs}
          />
        ))}
    </div>
  );
}

/* ──────────────── side panel ──────────────── */

export function SpanDetailDrawer({
  span,
  onClose,
}: {
  span: SpanLike | null;
  onClose: () => void;
}) {
  if (!span) return null;
  const cls = classifySpan(span.toolName);

  const copy = (val: any) => {
    try {
      const s = typeof val === 'string' ? val : JSON.stringify(val, null, 2);
      void navigator.clipboard.writeText(s);
    } catch {
      /* noop */
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-ink-900/20 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <aside
        className="w-full sm:w-[480px] h-full bg-white border-l border-cream-400 shadow-xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-cream-200 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span
                className={`inline-flex items-center justify-center h-5 w-5 rounded text-[11px] border ${cls.tint}`}
              >
                {cls.icon}
              </span>
              <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium">
                {cls.kind}
              </span>
            </div>
            <h3 className="font-mono text-sm text-ink-900 break-all">{span.toolName}</h3>
            <div className="mt-1 text-[11px] text-ink-500 font-mono break-all">{span.id}</div>
          </div>
          <button
            onClick={onClose}
            className="text-ink-400 hover:text-ink-700 text-lg leading-none px-1"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="px-5 py-3 grid grid-cols-3 gap-2 border-b border-cream-200">
          <Meta label="status" value={span.status} />
          <Meta
            label="duration"
            value={span.durationMs != null ? `${span.durationMs}ms` : '—'}
          />
          <Meta
            label="cost"
            value={span.costUsd != null ? `$${span.costUsd.toFixed(4)}` : '—'}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs">
          {span.errorMessage && (
            <div className="px-3 py-2 bg-red-50 border border-red-200 rounded-md text-red-700">
              <div className="text-[10px] uppercase tracking-eyebrow font-medium mb-1">error</div>
              <pre className="font-mono whitespace-pre-wrap break-all">{span.errorMessage}</pre>
            </div>
          )}
          <PrettyBlock label="input" value={span.inputJson} onCopy={() => copy(span.inputJson)} />
          <PrettyBlock label="output" value={span.outputJson} onCopy={() => copy(span.outputJson)} />
          <div className="text-[10px] text-ink-400">
            started {new Date(span.startedAt).toLocaleString()}
            {span.endedAt && ` · ended ${new Date(span.endedAt).toLocaleString()}`}
          </div>
        </div>
      </aside>
    </div>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-cream-50 rounded-md px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-eyebrow text-ink-400">{label}</div>
      <div className="text-xs font-mono text-ink-800 truncate">{value}</div>
    </div>
  );
}

function PrettyBlock({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: any;
  onCopy: () => void;
}) {
  if (value == null) {
    return (
      <div>
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400 mb-1">{label}</div>
        <div className="text-ink-400 italic text-[11px]">empty</div>
      </div>
    );
  }
  const pretty =
    typeof value === 'string' ? value : (() => {
      try {
        return JSON.stringify(value, null, 2);
      } catch {
        return String(value);
      }
    })();
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <div className="text-[10px] uppercase tracking-eyebrow text-ink-400">{label}</div>
        <button
          onClick={onCopy}
          className="text-[10px] text-ink-500 hover:text-claude-orange font-medium"
        >
          copy
        </button>
      </div>
      <pre className="font-mono text-[11px] text-ink-800 bg-cream-50 border border-cream-200 rounded-md p-2.5 whitespace-pre-wrap break-all max-h-72 overflow-y-auto">
        {pretty}
      </pre>
    </div>
  );
}
