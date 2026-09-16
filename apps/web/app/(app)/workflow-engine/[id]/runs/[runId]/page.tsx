'use client';

/**
 * Workflow Run Viewer — Stream D
 *
 * Route: /workflow-engine/[id]/runs/[runId]
 *
 * Purpose:
 *  Live observability for a single run. Three slabs:
 *   1. Header — status pill, duration, total cost, replay button, raw inputs.
 *   2. Gantt waterfall — horizontal status-colored bars per node, time-aligned
 *      against the run start. Clicking a bar opens the IO drawer for that node.
 *   3. IO drawer — input/output JSON trees, error stack (if failed), retry
 *      history, per-node cost (tokens in/out + USD).
 *
 * Live data:
 *  - Initial state comes from GET /workflow-engine/runs/:runId/replay (full
 *    timeline already there for terminal runs).
 *  - For RUNNING / PAUSED runs we additionally open an EventSource to
 *    /workflow-engine/runs/:runId/stream and merge events in. The Gantt bars
 *    extend live; a tail strip below shows the last 10 events for context.
 *
 * Tokens: cream / ink / claude-orange. Status colors come from STEP_STATUS so
 * the run viewer matches the rest of the engine UI.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { workflowEngineApi, fmtDateTime } from '@/lib/api-ext';
import { getToken } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/primitives';
import { STEP_STATUS } from '@/lib/workflow-engine-meta';

// ───────────── Types ─────────────

type RunStatus = 'running' | 'paused' | 'succeeded' | 'failed' | 'timeout' | 'canceled';

interface StepRow {
  id: string;
  order?: number;
  nodeId: string;
  nodeType: string;
  status: string;
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  inputs: any;
  outputs: any;
  errorMessage: string | null;
}

interface ReplayPayload {
  run: {
    id: string;
    workflowId: string;
    versionId: string;
    status: RunStatus;
    triggeredBy: string;
    inputs: any;
    outputs: any;
    errorMessage: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
    createdAt: string;
  };
  workflow: { id: string; name: string; description: string | null } | null;
  version: any;
  steps: StepRow[];
  fixture: any;
}

/** RunEventBus event shape — matches run-event-bus.ts. */
interface LiveEvent {
  kind:
    | 'run.started'
    | 'run.completed'
    | 'run.failed'
    | 'node.started'
    | 'node.progress'
    | 'node.completed'
    | 'node.failed'
    | 'node.retrying';
  runId: string;
  ts: number;
  seq: number;
  data: Record<string, any>;
}

// ───────────── Cost extraction ─────────────

/**
 * Recursively walks a step's inputs+outputs looking for token / USD signals
 * that LLM/Agent nodes drop in. Different actions use slightly different keys
 * (tokens_in / inputTokens / prompt_tokens / usage.input_tokens / ...). We do
 * a forgiving union scan so the IO drawer can show "cost" without each action
 * agreeing on a single field name.
 */
function extractCost(step: StepRow): {
  tokensIn: number;
  tokensOut: number;
  usd: number;
  found: boolean;
} {
  let tokensIn = 0;
  let tokensOut = 0;
  let usd = 0;
  let found = false;
  const visit = (v: any, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 4) return;
    for (const [k, val] of Object.entries(v)) {
      const kl = k.toLowerCase();
      if (typeof val === 'number' && Number.isFinite(val)) {
        if (kl === 'tokens_in' || kl === 'inputtokens' || kl === 'prompt_tokens' || kl === 'input_tokens') {
          tokensIn += val; found = true;
        } else if (kl === 'tokens_out' || kl === 'outputtokens' || kl === 'completion_tokens' || kl === 'output_tokens') {
          tokensOut += val; found = true;
        } else if (kl === 'usd' || kl === 'cost_usd' || kl === 'costusd' || kl === 'cost') {
          usd += val; found = true;
        }
      } else if (val && typeof val === 'object') {
        visit(val, depth + 1);
      }
    }
  };
  visit(step.inputs, 0);
  visit(step.outputs, 0);
  return { tokensIn, tokensOut, usd, found };
}

function totalRunCost(steps: StepRow[]): { tokensIn: number; tokensOut: number; usd: number } {
  let tokensIn = 0, tokensOut = 0, usd = 0;
  for (const s of steps) {
    const c = extractCost(s);
    tokensIn += c.tokensIn;
    tokensOut += c.tokensOut;
    usd += c.usd;
  }
  return { tokensIn, tokensOut, usd };
}

// ───────────── Status pill ─────────────

function StatusPill({ status }: { status: string }) {
  const meta = STEP_STATUS[status] ?? { ring: '#94a3b8', badge: 'bg-ink-100 text-ink-500', label: status };
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium ${meta.badge}`}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.ring }} />
      {meta.label}
    </span>
  );
}

// ───────────── Collapsible JSON tree ─────────────

function JsonTree({ value, depth = 0 }: { value: any; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  if (value === null || value === undefined) return <span className="text-ink-400">null</span>;
  if (typeof value !== 'object') {
    return (
      <span className={typeof value === 'string' ? 'text-emerald-700' : 'text-blue-700'}>
        {JSON.stringify(value)}
      </span>
    );
  }
  const isArray = Array.isArray(value);
  const entries = isArray ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
  if (entries.length === 0) return <span className="text-ink-400">{isArray ? '[]' : '{}'}</span>;
  return (
    <div className="font-mono text-[11px]">
      <button onClick={() => setOpen((x) => !x)} className="text-ink-500 hover:text-ink-900">
        {open ? '▼' : '▶'} {isArray ? `[${entries.length}]` : `{${entries.length}}`}
      </button>
      {open && (
        <div className="pl-4 border-l border-cream-300 ml-1.5 mt-0.5 space-y-0.5">
          {entries.map(([k, v]) => (
            <div key={k}>
              <span className="text-claude-600">{k}</span>
              <span className="text-ink-400">: </span>
              <JsonTree value={v} depth={depth + 1} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ───────────── Gantt waterfall ─────────────

interface GanttBar {
  step: StepRow;
  startMs: number; // offset from run start
  durationMs: number;
  isLive: boolean;
}

function buildGantt(
  steps: StepRow[],
  runStartedAt: number | null,
  now: number,
): { bars: GanttBar[]; totalMs: number } {
  if (!runStartedAt || steps.length === 0) return { bars: [], totalMs: 1000 };
  const bars: GanttBar[] = [];
  let maxEnd = 0;
  for (const s of steps) {
    const startAtMs = s.startedAt ? new Date(s.startedAt).getTime() : runStartedAt;
    const startMs = Math.max(0, startAtMs - runStartedAt);
    const isLive = s.status === 'running' || s.status === 'retrying';
    const endAtMs = s.finishedAt
      ? new Date(s.finishedAt).getTime()
      : isLive
        ? now
        : startAtMs + (s.durationMs ?? 0);
    const durationMs = Math.max(50, endAtMs - startAtMs);
    bars.push({ step: s, startMs, durationMs, isLive });
    maxEnd = Math.max(maxEnd, startMs + durationMs);
  }
  return { bars, totalMs: Math.max(1000, maxEnd) };
}

function GanttWaterfall({
  bars,
  totalMs,
  selectedStepId,
  onSelect,
}: {
  bars: GanttBar[];
  totalMs: number;
  selectedStepId: string | null;
  onSelect: (s: StepRow) => void;
}) {
  if (bars.length === 0) {
    return (
      <div className="rounded-lg border border-cream-400 bg-white p-8 text-center text-sm text-ink-500">
        尚无步骤 — 等待执行器写入第一个节点……
      </div>
    );
  }
  const fmtMs = (ms: number) =>
    ms < 1000 ? `${ms.toFixed(0)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${(ms / 60_000).toFixed(1)}m`;

  return (
    <div className="rounded-lg border border-cream-400 bg-white">
      {/* x-axis (5 ticks) */}
      <div className="relative h-6 border-b border-cream-300 px-44 text-[10px] text-ink-400">
        {[0, 0.25, 0.5, 0.75, 1].map((p) => (
          <span
            key={p}
            className="absolute top-1"
            style={{ left: `calc(${p * 100}% - ${p === 1 ? '36px' : '0px'})` }}
          >
            {fmtMs(p * totalMs)}
          </span>
        ))}
      </div>
      <div className="divide-y divide-cream-200">
        {bars.map(({ step, startMs, durationMs, isLive }) => {
          const meta = STEP_STATUS[step.status] ?? STEP_STATUS.pending;
          const leftPct = (startMs / totalMs) * 100;
          const widthPct = Math.max(0.5, (durationMs / totalMs) * 100);
          const isSelected = selectedStepId === step.id;
          return (
            <button
              key={step.id}
              onClick={() => onSelect(step)}
              className={`group w-full text-left flex items-stretch hover:bg-cream-50 transition-colors ${isSelected ? 'bg-cream-100' : ''}`}
              title={`${step.nodeId} (${step.nodeType}) — ${meta.label} — ${fmtMs(durationMs)}`}
            >
              {/* label rail (fixed width matches header padding) */}
              <div className="w-44 flex-none px-3 py-2 flex items-center gap-2 border-r border-cream-200">
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.ring }} />
                <span className="font-mono text-[11px] text-ink-700 truncate">{step.nodeId}</span>
                {step.attempt > 1 && (
                  <span className="text-[10px] text-amber-600 font-semibold">×{step.attempt}</span>
                )}
              </div>
              {/* bar lane */}
              <div className="flex-1 relative h-9 my-0.5">
                <div
                  className={`absolute top-1.5 bottom-1.5 rounded ${isLive ? 'animate-pulse' : ''}`}
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    background: meta.ring,
                    opacity: isLive ? 0.7 : 0.85,
                    boxShadow: isSelected ? '0 0 0 2px rgba(217,119,6,0.7)' : undefined,
                  }}
                />
                <span
                  className="absolute top-1/2 -translate-y-1/2 text-[10px] text-ink-600 pointer-events-none whitespace-nowrap"
                  style={{ left: `calc(${leftPct}% + ${widthPct}% + 6px)` }}
                >
                  {fmtMs(durationMs)} · {step.nodeType}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ───────────── IO drawer (right sheet) ─────────────

function IODrawer({
  step,
  allStepsForNode,
  onClose,
  onReplayFromNode,
  replayDisabled,
}: {
  step: StepRow;
  allStepsForNode: StepRow[];
  onClose: () => void;
  onReplayFromNode: (step: StepRow) => void;
  replayDisabled: boolean;
}) {
  const cost = extractCost(step);
  const meta = STEP_STATUS[step.status] ?? STEP_STATUS.pending;
  // Sort retry history ascending by attempt for readable timeline
  const retries = useMemo(
    () => [...allStepsForNode].sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0)),
    [allStepsForNode],
  );

  return (
    <>
      {/* overlay */}
      <div
        className="fixed inset-0 bg-ink-900/30 z-40"
        onClick={onClose}
        aria-hidden
      />
      {/* sheet */}
      <aside
        className="fixed top-0 right-0 bottom-0 w-full sm:w-[560px] max-w-[90vw] bg-white shadow-2xl z-50 flex flex-col"
        role="dialog"
        aria-label="节点 IO 详情"
      >
        <header className="px-5 py-4 border-b border-cream-300 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm text-ink-900 truncate">{step.nodeId}</span>
              <StatusPill status={step.status} />
            </div>
            <div className="text-xs text-ink-500 mt-1">
              {step.nodeType}
              {step.attempt > 1 && <span className="ml-2 text-amber-600">第 {step.attempt} 次尝试</span>}
              {step.durationMs != null && (
                <span className="ml-2">· 耗时 {step.durationMs < 1000 ? `${step.durationMs}ms` : `${(step.durationMs / 1000).toFixed(2)}s`}</span>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-ink-500 hover:text-ink-900 text-lg leading-none px-2"
            aria-label="关闭"
          >
            ×
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Replay-from-node */}
          <div className="rounded border border-cream-300 bg-cream-50 p-3 flex items-center justify-between gap-3">
            <div className="text-xs text-ink-600">
              从该节点重新运行(将创建新 run,上游 outputs 复用本次运行的快照)
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onReplayFromNode(step)}
              disabled={replayDisabled}
              title={replayDisabled ? '运行未结束或无权限' : ''}
            >
              ↻ 从此节点重跑
            </Button>
          </div>

          {/* Error stack */}
          {step.errorMessage && (
            <section>
              <h3 className="text-xs font-semibold text-red-700 mb-1.5">错误</h3>
              <pre className="text-[11px] font-mono bg-red-50 text-red-800 p-3 rounded border border-red-200 overflow-x-auto whitespace-pre-wrap">
                {step.errorMessage}
              </pre>
            </section>
          )}

          {/* Cost */}
          {(cost.found || cost.tokensIn || cost.tokensOut || cost.usd) ? (
            <section>
              <h3 className="text-xs font-semibold text-ink-700 mb-1.5">成本</h3>
              <div className="flex items-center gap-3 text-xs">
                <span className="px-2 py-1 rounded bg-cream-100 text-ink-700">
                  in <span className="font-mono">{cost.tokensIn.toLocaleString()}</span> tok
                </span>
                <span className="px-2 py-1 rounded bg-cream-100 text-ink-700">
                  out <span className="font-mono">{cost.tokensOut.toLocaleString()}</span> tok
                </span>
                <span className="px-2 py-1 rounded bg-claude-50 text-claude-700 font-medium">
                  ${cost.usd.toFixed(4)}
                </span>
              </div>
            </section>
          ) : null}

          {/* Retry history */}
          {retries.length > 1 && (
            <section>
              <h3 className="text-xs font-semibold text-ink-700 mb-1.5">重试历史</h3>
              <div className="space-y-1.5">
                {retries.map((r) => (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded border ${r.id === step.id ? 'border-claude-orange bg-cream-50' : 'border-cream-300'}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-ink-500">尝试 #{r.attempt}</span>
                      <StatusPill status={r.status} />
                    </div>
                    <span className="text-[11px] text-ink-500">
                      {r.durationMs != null ? (r.durationMs < 1000 ? `${r.durationMs}ms` : `${(r.durationMs / 1000).toFixed(2)}s`) : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Inputs */}
          <section>
            <h3 className="text-xs font-semibold text-ink-700 mb-1.5">输入</h3>
            <div className="rounded border border-cream-300 bg-cream-50 p-3 max-h-72 overflow-auto">
              {step.inputs == null ? <span className="text-xs text-ink-400">(空)</span> : <JsonTree value={step.inputs} />}
            </div>
          </section>

          {/* Outputs */}
          <section>
            <h3 className="text-xs font-semibold text-ink-700 mb-1.5">输出</h3>
            <div className="rounded border border-cream-300 bg-cream-50 p-3 max-h-72 overflow-auto">
              {step.outputs == null ? <span className="text-xs text-ink-400">(空)</span> : <JsonTree value={step.outputs} />}
            </div>
          </section>
        </div>
      </aside>
    </>
  );
}

// ───────────── Live event tail strip ─────────────

function LiveTail({ events, status }: { events: LiveEvent[]; status: RunStatus }) {
  if (events.length === 0) return null;
  const tail = events.slice(-10).reverse();
  const isLive = status === 'running' || status === 'paused';
  return (
    <div className="rounded-lg border border-cream-400 bg-white p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className={`w-2 h-2 rounded-full ${isLive ? 'bg-emerald-500 animate-pulse' : 'bg-ink-300'}`} />
        <span className="text-xs font-semibold text-ink-700">实时事件流</span>
        <span className="text-[10px] text-ink-400">{isLive ? '订阅中' : '已断开'}</span>
      </div>
      <div className="space-y-1 font-mono text-[11px] max-h-40 overflow-y-auto">
        {tail.map((e) => (
          <div key={e.seq} className="flex items-start gap-2">
            <span className="text-ink-400 flex-none">#{e.seq}</span>
            <span
              className={
                e.kind === 'node.failed' || e.kind === 'run.failed'
                  ? 'text-red-700'
                  : e.kind === 'node.completed' || e.kind === 'run.completed'
                    ? 'text-emerald-700'
                    : e.kind === 'node.retrying'
                      ? 'text-amber-700'
                      : 'text-blue-700'
              }
            >
              {e.kind}
            </span>
            <span className="text-ink-600 truncate">
              {e.data?.nodeId ? `${e.data.nodeId}` : ''}
              {e.data?.attempt && e.data.attempt > 1 ? ` ×${e.data.attempt}` : ''}
              {e.data?.durationMs != null ? ` ${e.data.durationMs}ms` : ''}
              {e.data?.error?.message ? `  ${String(e.data.error.message).slice(0, 80)}` : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ───────────── Page ─────────────

export default function WorkflowRunViewerPage() {
  const params = useParams();
  const router = useRouter();
  const workflowId = params.id as string;
  const runId = params.runId as string;

  const [payload, setPayload] = useState<ReplayPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live state
  const [liveStatus, setLiveStatus] = useState<RunStatus | null>(null);
  const [liveSteps, setLiveSteps] = useState<Record<string, StepRow>>({});
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const seenSeqRef = useRef<Set<number>>(new Set());

  // Selected step (for IO drawer)
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Clock tick so live-bar widths grow while running (1Hz is plenty)
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const isLive = liveStatus === 'running' || liveStatus === 'paused';
    if (!isLive) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [liveStatus]);

  // Initial fetch
  const load = useCallback(() => {
    workflowEngineApi
      .replay(runId)
      .then((p) => {
        setPayload(p as ReplayPayload);
        setLiveStatus(p.run.status as RunStatus);
        setError(null);
      })
      .catch((e) => setError(friendlyError(e)));
  }, [runId]);
  useEffect(() => { load(); }, [load]);

  // Merge replay snapshot + live SSE updates
  const mergedSteps = useMemo<StepRow[]>(() => {
    if (!payload) return [];
    const map = new Map<string, StepRow>();
    for (const s of payload.steps) map.set(s.id, s);
    for (const s of Object.values(liveSteps)) {
      const prior = map.get(s.id);
      map.set(s.id, prior ? { ...prior, ...s } : s);
    }
    // For steps that came purely from live events (no id from DB row),
    // they'll already have stable synthetic ids (nodeId+attempt).
    return Array.from(map.values()).sort((a, b) => {
      const ta = a.startedAt ? new Date(a.startedAt).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.startedAt ? new Date(b.startedAt).getTime() : Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return (a.attempt ?? 0) - (b.attempt ?? 0);
    });
  }, [payload, liveSteps]);

  // SSE subscription — only while run is non-terminal
  useEffect(() => {
    if (!payload) return;
    const isLive = liveStatus === 'running' || liveStatus === 'paused';
    if (!isLive) return;
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    const token = getToken();
    if (!token) return;

    const url = workflowEngineApi.runStreamUrl(runId, token);
    let es: EventSource;
    try {
      es = new EventSource(url);
    } catch {
      return;
    }

    const ingestEvent = (kind: LiveEvent['kind'], raw: any) => {
      // The server payload is the RunEvent itself (kind/runId/ts/seq/data).
      // Defensive: tolerate either wrapped or unwrapped shape.
      const ev: LiveEvent = raw?.seq != null && raw?.data != null ? raw : {
        kind,
        runId,
        ts: Date.now(),
        seq: (seenSeqRef.current.size + 1),
        data: raw ?? {},
      };
      if (seenSeqRef.current.has(ev.seq)) return;
      seenSeqRef.current.add(ev.seq);
      setEvents((prev) => [...prev, ev].slice(-200));

      // Translate node-level events into synthetic step rows so the Gantt
      // can draw bars before the DB row reaches us via the next replay poll.
      if (
        ev.kind === 'node.started' ||
        ev.kind === 'node.retrying' ||
        ev.kind === 'node.completed' ||
        ev.kind === 'node.failed'
      ) {
        const d = ev.data ?? {};
        const stepId: string = d.stepId ?? `live-${d.nodeId}-${d.attempt ?? 1}`;
        setLiveSteps((prev) => {
          const prior = prev[stepId] ?? {
            id: stepId,
            nodeId: d.nodeId,
            nodeType: d.nodeType ?? 'unknown',
            attempt: d.attempt ?? 1,
            status: 'running',
            startedAt: d.startedAt ?? new Date(ev.ts).toISOString(),
            finishedAt: null,
            durationMs: null,
            inputs: d.inputs ?? null,
            outputs: null,
            errorMessage: null,
          };
          let next: StepRow = { ...prior };
          if (ev.kind === 'node.started' || ev.kind === 'node.retrying') {
            next.status = ev.kind === 'node.retrying' ? 'retrying' : 'running';
            next.startedAt = d.startedAt ?? next.startedAt;
            if (d.inputs && next.inputs == null) next.inputs = d.inputs;
          } else if (ev.kind === 'node.completed') {
            next.status = 'succeeded';
            next.finishedAt = d.finishedAt ?? new Date(ev.ts).toISOString();
            next.durationMs = d.durationMs ?? next.durationMs;
            next.outputs = d.outputs ?? next.outputs;
            if (d.inputs) next.inputs = d.inputs;
          } else if (ev.kind === 'node.failed') {
            next.status = 'failed';
            next.finishedAt = d.finishedAt ?? new Date(ev.ts).toISOString();
            next.errorMessage = d.error?.message ?? next.errorMessage;
          }
          return { ...prev, [stepId]: next };
        });
      } else if (ev.kind === 'run.completed' || ev.kind === 'run.failed') {
        setLiveStatus((ev.data?.status as RunStatus) ?? (ev.kind === 'run.completed' ? 'succeeded' : 'failed'));
        // Trigger a fresh replay fetch so we backfill final DB rows + outputs
        setTimeout(load, 500);
      }
    };

    // Wire up every named event kind. The default `onmessage` is unused
    // because the server always sends `event: <kind>` frames.
    const kinds: LiveEvent['kind'][] = [
      'run.started', 'run.completed', 'run.failed',
      'node.started', 'node.progress', 'node.completed', 'node.failed', 'node.retrying',
    ];
    const handlers: Array<[string, (ev: MessageEvent) => void]> = [];
    for (const kind of kinds) {
      const h = (mev: MessageEvent) => {
        try { ingestEvent(kind, JSON.parse(mev.data)); } catch { /* ignore */ }
      };
      es.addEventListener(kind, h as any);
      handlers.push([kind, h]);
    }
    // `ready` is the snapshot frame the server sends right after subscribe.
    const readyHandler = (mev: MessageEvent) => {
      try {
        const snap = JSON.parse(mev.data);
        if (snap?.status) setLiveStatus(snap.status as RunStatus);
      } catch { /* ignore */ }
    };
    es.addEventListener('ready', readyHandler as any);
    // `end` arrives when the server has already terminal status at subscribe time.
    const endHandler = () => { setTimeout(load, 200); };
    es.addEventListener('end', endHandler as any);

    es.onerror = () => {
      // EventSource auto-reconnects; we just close on hard failure once the
      // run is terminal so we don't dangle a connection.
      if (liveStatus !== 'running' && liveStatus !== 'paused') {
        es.close();
      }
    };

    return () => {
      for (const [kind, h] of handlers) es.removeEventListener(kind, h as any);
      es.removeEventListener('ready', readyHandler as any);
      es.removeEventListener('end', endHandler as any);
      es.close();
    };
    // We intentionally don't depend on `liveStatus` so we don't tear down the
    // stream the moment the first terminal event arrives — onerror handles that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload?.run?.id, runId]);

  // Gantt model
  const runStartedAtMs = useMemo(
    () => (payload?.run?.startedAt ? new Date(payload.run.startedAt).getTime() : null),
    [payload?.run?.startedAt],
  );
  const { bars, totalMs } = useMemo(
    () => buildGantt(mergedSteps, runStartedAtMs, now),
    [mergedSteps, runStartedAtMs, now],
  );

  // Cost rollup
  const cost = useMemo(() => totalRunCost(mergedSteps), [mergedSteps]);

  // Drawer step lookup
  const selectedStep = useMemo<StepRow | null>(
    () => (selectedStepId ? mergedSteps.find((s) => s.id === selectedStepId) ?? null : null),
    [selectedStepId, mergedSteps],
  );
  const allStepsForSelectedNode = useMemo<StepRow[]>(
    () => (selectedStep ? mergedSteps.filter((s) => s.nodeId === selectedStep.nodeId) : []),
    [selectedStep, mergedSteps],
  );

  const onReplayFromNode = useCallback(
    async (step: StepRow) => {
      const ok = await confirmDialog({
        title: '从此节点重新运行?',
        body: `将创建新 run,从节点 ${step.nodeId} 开始执行,上游 outputs 复用本次运行的快照。`,
        confirmText: '重跑',
      });
      if (!ok) return;
      try {
        const r = await workflowEngineApi.rerunFromStep(runId, step.id);
        toast.success(`已创建新 run(复用 ${r.reusedAncestors} 个上游节点)`);
        router.push(`/workflow-engine/${workflowId}/runs/${r.newRunId}`);
      } catch (e: any) {
        toast.error(friendlyError(e));
      }
    },
    [runId, workflowId, router],
  );

  // ─── Render ───

  if (error) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-4xl mx-auto">
        <button onClick={() => router.push(`/workflow-engine/${workflowId}`)} className="text-sm text-ink-500 hover:text-ink-900 mb-3">← 返回工作流</button>
        <div className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-700">{error}</div>
      </div>
    );
  }
  if (!payload) {
    return (
      <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-6xl mx-auto">
        <div className="text-sm text-ink-400">加载运行详情…</div>
      </div>
    );
  }

  const status = liveStatus ?? (payload.run.status as RunStatus);
  const isLive = status === 'running' || status === 'paused';
  const totalDurationMs = payload.run.durationMs ?? (runStartedAtMs ? now - runStartedAtMs : 0);
  const replayDisabled = isLive; // can't replay until run terminates

  return (
    <div className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1400px] mx-auto">
      <div className="flex items-center gap-3 mb-3">
        <Link href={`/workflow-engine/${workflowId}`} className="text-sm text-ink-500 hover:text-ink-900">
          ← 返回工作流
        </Link>
        <span className="text-ink-300">/</span>
        <span className="text-sm text-ink-600">运行 <span className="font-mono">{runId.slice(0, 8)}</span></span>
      </div>

      {/* Header card */}
      <div className="rounded-lg border border-cream-400 bg-white p-4 mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold truncate">
              {payload.workflow?.name ?? '工作流'}
            </h1>
            <StatusPill status={status} />
            {isLive && (
              <span className="text-[10px] text-emerald-700 font-semibold uppercase tracking-wide animate-pulse">
                LIVE
              </span>
            )}
          </div>
          <div className="mt-1 text-xs text-ink-500 flex flex-wrap gap-x-4 gap-y-1">
            <span>开始 {payload.run.startedAt ? fmtDateTime(payload.run.startedAt) : '—'}</span>
            <span>耗时 {totalDurationMs < 1000 ? `${totalDurationMs}ms` : `${(totalDurationMs / 1000).toFixed(2)}s`}</span>
            <span>节点 {mergedSteps.length}</span>
            <span>
              成本 <span className="font-mono">${cost.usd.toFixed(4)}</span>
              <span className="text-ink-400"> · {cost.tokensIn.toLocaleString()}/{cost.tokensOut.toLocaleString()} tok</span>
            </span>
          </div>
          {payload.run.errorMessage && (
            <div className="mt-2 text-xs text-red-700 bg-red-50 px-2 py-1.5 rounded border border-red-200">
              {payload.run.errorMessage}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 flex-none">
          <Link
            href={`/workflow-engine/runs/${runId}`}
            className="text-xs text-ink-500 hover:text-ink-900 border border-cream-400 px-3 py-1.5 rounded hover:bg-cream-50"
          >
            旧版调试器
          </Link>
        </div>
      </div>

      {/* Inputs */}
      {payload.run.inputs && Object.keys(payload.run.inputs).length > 0 && (
        <details className="mb-4 rounded-lg border border-cream-300 bg-cream-50 p-3">
          <summary className="text-xs font-semibold text-ink-700 cursor-pointer select-none">
            运行输入(点击展开)
          </summary>
          <div className="mt-2"><JsonTree value={payload.run.inputs} /></div>
        </details>
      )}

      {/* Gantt waterfall */}
      <div className="mb-4">
        <h2 className="text-xs font-semibold text-ink-700 mb-2">瀑布图</h2>
        <GanttWaterfall
          bars={bars}
          totalMs={totalMs}
          selectedStepId={selectedStepId}
          onSelect={(s) => setSelectedStepId(s.id)}
        />
      </div>

      {/* Live tail */}
      {events.length > 0 && (
        <div className="mb-4">
          <LiveTail events={events} status={status} />
        </div>
      )}

      {/* IO drawer (right sheet) */}
      {selectedStep && (
        <IODrawer
          step={selectedStep}
          allStepsForNode={allStepsForSelectedNode}
          onClose={() => setSelectedStepId(null)}
          onReplayFromNode={onReplayFromNode}
          replayDisabled={replayDisabled}
        />
      )}
    </div>
  );
}
