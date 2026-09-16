/**
 * Run viewer v2 — shared formatters, type guards, and rollup utilities.
 *
 * Reused by every component under `components/workflow-engine/run-viewer/*`
 * and the `useRunStream` hook. Single-file home so render code stays declarative.
 *
 * Why here (not api-ext.ts):
 *   api-ext.ts is owned by another stream (engine API surface) — the run-stream
 *   helpers are presentation-layer details that belong with the viewer.
 */

import type { TimelineStep } from '@/components/workflow-engine/step-timeline';

// ─────────────────────────────── Types ───────────────────────────────

export type RunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timeout'
  | 'canceled'
  | 'waiting'
  | 'paused';

export type StepStatus =
  | 'pending'
  | 'running'
  | 'retrying'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'compensated'
  | 'canceled';

export interface RawStep {
  id: string;
  order?: number;
  nodeId: string;
  nodeType: string;
  status: string;
  attempt: number;
  inputs: any;
  outputs: any;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  /** Optional, populated by the SSE stream when retry policy includes back-offs */
  retries?: RetryAttempt[];
  /** Optional: per-step cost rollup (tokens / credits / $) — provided by Stream A */
  cost?: StepCost | null;
  /** Optional: signal it is waiting on (wait_event node, paused, etc.) */
  waitingFor?: WaitingMeta | null;
  /** Optional: compensation step that was fired for this saga */
  compensationOf?: string | null;
}

export interface RetryAttempt {
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  status: string;
  errorMessage: string | null;
  errorCode?: string | null;
  backoffMs?: number;
}

export interface StepCost {
  /** LLM input tokens */
  inputTokens?: number;
  /** LLM output tokens */
  outputTokens?: number;
  /** Total LLM tokens (input + output, including thinking) */
  totalTokens?: number;
  /** Internal credit charge for this step (post-meter) */
  credits?: number;
  /** Approx USD cost (if upstream can compute) */
  usd?: number;
  /** Optional model used (anthropic/claude-sonnet-4.5 etc.) */
  model?: string;
}

export interface WaitingMeta {
  kind: 'wait_event' | 'paused' | 'manual_approval';
  channel?: string | null;
  expectedAt?: string | null;
  description?: string | null;
}

export interface RunDetail {
  id: string;
  workflowId: string;
  versionId: string;
  status: string;
  triggeredBy: string;
  inputs: any;
  outputs: any;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface ReplayPayload {
  run: RunDetail;
  workflow: { id: string; name: string; description: string | null } | null;
  version: { version: number; definition: any } | null;
  steps: RawStep[];
  fixture: any;
}

// ─────────────────────────────── Formatters ───────────────────────────────

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function fmtNumber(n: number | null | undefined, fractionDigits = 0): string {
  if (n == null) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: fractionDigits });
}

export function fmtUsd(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n < 0.01) return '$<0.01';
  return `$${n.toFixed(n < 1 ? 4 : 2)}`;
}

export function fmtRelTime(d: string | null | undefined, anchor: number | null): string {
  if (!d || anchor == null) return '';
  const t = new Date(d).getTime();
  const delta = t - anchor;
  if (delta < 0) return '0s';
  if (delta < 1000) return `+${delta}ms`;
  return `+${(delta / 1000).toFixed(1)}s`;
}

/** Best-effort JSON sizing — used in the I/O drawer to flag huge payloads. */
export function jsonSize(value: any): number {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return 0;
  }
}

/** Strip noisy keys that bloat the IO inspector (e.g. raw HTML, base64). */
const NOISY_KEYS = new Set(['raw', 'rawHtml', 'rawText', 'screenshot', 'imageBase64', 'b64Json']);
export function truncateJson(value: any, maxChars = 50_000): { value: any; truncated: boolean; bytes: number } {
  if (value == null) return { value, truncated: false, bytes: 0 };
  const bytes = jsonSize(value);
  if (bytes <= maxChars) return { value, truncated: false, bytes };
  try {
    const cloned = JSON.parse(JSON.stringify(value));
    pruneNoisyKeys(cloned);
    const after = jsonSize(cloned);
    if (after <= maxChars) return { value: cloned, truncated: true, bytes };
    // Last resort: stringify and truncate.
    const s = JSON.stringify(value, null, 2).slice(0, maxChars);
    return { value: `${s}\n\n…(已截断 ${(bytes - maxChars) / 1024 | 0}KB)`, truncated: true, bytes };
  } catch {
    return { value, truncated: false, bytes };
  }
}
function pruneNoisyKeys(v: any) {
  if (Array.isArray(v)) {
    v.forEach(pruneNoisyKeys);
    return;
  }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) {
      if (NOISY_KEYS.has(k) && typeof v[k] === 'string' && v[k].length > 2000) {
        v[k] = `…(${v[k].length}B 已折叠)`;
      } else {
        pruneNoisyKeys(v[k]);
      }
    }
  }
}

// ─────────────────────────────── Step shaping ───────────────────────────────

/** Reshape backend step rows into the TimelineStep shape consumed by StepTimeline. */
export function toTimelineSteps(steps: RawStep[]): TimelineStep[] {
  return steps.map((s) => ({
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
}

/** Group steps by nodeId, picking the latest attempt as the visible one. */
export function dedupeLatestAttempt(steps: RawStep[]): RawStep[] {
  const byNode = new Map<string, RawStep>();
  for (const s of steps) {
    const existing = byNode.get(s.nodeId);
    if (!existing || s.attempt > existing.attempt) byNode.set(s.nodeId, s);
  }
  return Array.from(byNode.values()).sort((a, b) => {
    const ao = a.order ?? 0;
    const bo = b.order ?? 0;
    if (ao !== bo) return ao - bo;
    return (a.startedAt ?? '').localeCompare(b.startedAt ?? '');
  });
}

/** Collect every attempt for a single node — used by RetryTimeline. */
export function attemptsForNode(steps: RawStep[], nodeId: string): RawStep[] {
  return steps
    .filter((s) => s.nodeId === nodeId)
    .sort((a, b) => a.attempt - b.attempt);
}

/** Steps that ran as compensation handlers (saga rollback). */
export function compensationSteps(steps: RawStep[]): RawStep[] {
  return steps.filter((s) => s.compensationOf || s.status === 'compensated');
}

// ─────────────────────────────── Cost rollup ───────────────────────────────

export interface CostRollup {
  totalSteps: number;
  llmSteps: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  credits: number;
  usd: number;
  totalLatencyMs: number;
  topCostlySteps: Array<{ nodeId: string; nodeType: string; tokens: number; usd: number }>;
}

export function rollupCost(steps: RawStep[]): CostRollup {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let credits = 0;
  let usd = 0;
  let latency = 0;
  let llmSteps = 0;
  const perStep: Array<{ nodeId: string; nodeType: string; tokens: number; usd: number }> = [];
  for (const s of steps) {
    if (s.durationMs) latency += s.durationMs;
    const c = s.cost ?? null;
    if (!c) continue;
    const stepTokens = c.totalTokens ?? (c.inputTokens ?? 0) + (c.outputTokens ?? 0);
    inputTokens += c.inputTokens ?? 0;
    outputTokens += c.outputTokens ?? 0;
    totalTokens += stepTokens;
    credits += c.credits ?? 0;
    usd += c.usd ?? 0;
    if (stepTokens > 0 || (c.usd ?? 0) > 0) llmSteps++;
    perStep.push({ nodeId: s.nodeId, nodeType: s.nodeType, tokens: stepTokens, usd: c.usd ?? 0 });
  }
  perStep.sort((a, b) => b.tokens - a.tokens);
  return {
    totalSteps: steps.length,
    llmSteps,
    inputTokens,
    outputTokens,
    totalTokens,
    credits,
    usd,
    totalLatencyMs: latency,
    topCostlySteps: perStep.slice(0, 5),
  };
}

// ─────────────────────────────── Status tone ───────────────────────────────

export const RUN_STATUS_TONE: Record<string, string> = {
  succeeded: 'bg-emerald-100 text-emerald-700',
  running: 'bg-blue-100 text-blue-700 animate-pulse',
  failed: 'bg-red-100 text-red-700',
  queued: 'bg-cream-100 text-ink-500',
  timeout: 'bg-amber-100 text-amber-700',
  canceled: 'bg-ink-100 text-ink-500',
  waiting: 'bg-violet-100 text-violet-700',
  paused: 'bg-amber-100 text-amber-700',
};

export function runStatusTone(status: string): string {
  return RUN_STATUS_TONE[status] ?? 'bg-cream-100 text-ink-500';
}

/** True if the run is currently in a state where SSE makes sense. */
export function isLive(status: string): boolean {
  return status === 'queued' || status === 'running' || status === 'waiting' || status === 'paused';
}

/** True if there's a signal that can be injected (the run is suspended). */
export function isWaitingForSignal(status: string): boolean {
  return status === 'waiting' || status === 'paused';
}

/** True if a cancel/pause action is meaningful for this run. */
export function canCancel(status: string): boolean {
  return status === 'queued' || status === 'running' || status === 'waiting' || status === 'paused';
}
