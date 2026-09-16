/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Step-trace builder.
//
// Given a workflow definition (nodes + edges) and a desired run outcome,
// fabricates a believable sequence of WorkflowStepRun rows: per-node inputs,
// outputs, statuses, retry attempts, durations, and timestamps that all chain
// up from a run startedAt anchor.
//
// Deterministic by (runId, nodeId) — same inputs ⇒ same outputs, so re-runs
// of the seeder don't churn the data.
// ─────────────────────────────────────────────────────────────────────────────

import type { WorkflowRunStatus, WorkflowStepStatus } from '@prisma/client';

// ── Types ────────────────────────────────────────────────────────────────────

export interface FixtureNode {
  id: string;
  type: string;
  label?: string;
  params?: Record<string, any>;
}

export interface FixtureEdge {
  from: string;
  to: string;
  when?: string;
}

export interface FixtureDefinition {
  nodes: FixtureNode[];
  edges: FixtureEdge[];
  inputs?: Record<string, any>;
}

export interface FabricatedStep {
  nodeId: string;
  nodeType: string;
  status: WorkflowStepStatus;
  attempt: number;
  inputs: Record<string, any> | null;
  outputs: Record<string, any> | null;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
}

export interface FabricateOpts {
  startedAt: Date;
  /** desired final outcome */
  outcome: WorkflowRunStatus;
  /** node id at which to inject failure (only for failed/timeout outcomes) */
  failNodeId?: string;
  /** node ids that should retry (1→succeed after N attempts) */
  retryNodeIds?: Array<{ nodeId: string; attempts: number }>;
  /** node id at which to stop (canceled / running) */
  stopAtNodeId?: string;
}

// ── Hash → deterministic pseudo-random ──────────────────────────────────────

function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function rand(seed: string, min: number, max: number): number {
  const h = hash32(seed);
  return min + (h % Math.max(1, max - min));
}

// ── Topological order ────────────────────────────────────────────────────────

function topoSort(def: FixtureDefinition): string[] {
  const indeg = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const n of def.nodes) {
    indeg.set(n.id, 0);
    children.set(n.id, []);
  }
  for (const e of def.edges) {
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    children.get(e.from)!.push(e.to);
  }
  const order: string[] = [];
  const queue: string[] = [];
  for (const [id, n] of indeg.entries()) if (n === 0) queue.push(id);
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const ch of children.get(id) ?? []) {
      indeg.set(ch, (indeg.get(ch) ?? 0) - 1);
      if (indeg.get(ch) === 0) queue.push(ch);
    }
  }
  // Fallback — append any leftover (shouldn't happen on valid DAG)
  for (const n of def.nodes) if (!order.includes(n.id)) order.push(n.id);
  return order;
}

// ── Per-node-type output synthesis ──────────────────────────────────────────

function synthOutputs(node: FixtureNode, seed: string): Record<string, any> {
  const r = (lo: number, hi: number) => rand(seed + ':' + node.id, lo, hi);
  switch (node.type) {
    case 'manual_input':
    case 'noop':
      return { ...(node.params ?? {}) };
    case 'http_request':
      return {
        status: 200,
        body: { ok: true, fetchedAt: new Date().toISOString(), traceId: seed.slice(0, 8) },
        latencyMs: r(120, 880),
      };
    case 'sleep':
      return { sleptSec: node.params?.seconds ?? 1 };
    case 'transform':
    case 'map_expr':
    case 'filter':
      return { result: Array.from({ length: r(3, 18) }, (_, i) => ({ idx: i, score: r(10, 100) / 100 })) };
    case 'aggregate':
      return { count: r(8, 96), sum: r(1200, 18400), avg: r(40, 220) / 10 };
    case 'set_vars':
      return { vars: { thresholdCents: r(2500, 9800), enabled: true } };
    case 'template':
      return { rendered: 'Hello {{name}} — your dashboard is ready.' };
    case 'branch':
    case 'switch':
      return { branch: r(0, 100) > 50 ? 'a' : 'b' };
    case 'assert':
      return { ok: true };
    case 'llm_classify':
      return { label: ['promoter', 'detractor', 'neutral'][r(0, 3)], confidence: r(78, 99) / 100 };
    case 'llm_extract':
      return { fields: { brand: 'Acme', sizeIn: 6, color: 'charcoal' }, confidence: r(80, 99) / 100 };
    case 'llm_score':
      return { score: r(40, 96) / 100, rubric: 'overall_quality' };
    case 'llm_generate':
    case 'summarize':
    case 'reflect':
      return {
        text: 'Generated copy — three benefit-led bullets emphasizing cork sustainability, grip, and lifetime warranty.',
        tokensIn: r(800, 2400),
        tokensOut: r(220, 940),
        costUsd: r(8, 88) / 1000,
      };
    case 'critic':
      return { pass: r(0, 100) > 18, score: r(60, 96) / 100, issues: [] };
    case 'agent_loop':
      return {
        steps: r(3, 9),
        finalAnswer: 'Recommended PPC adjustments: pause 2 high-ACoS keywords, raise bid on 5 high-conv terms.',
        tokensIn: r(2200, 8800),
        tokensOut: r(420, 1840),
        costUsd: r(22, 188) / 1000,
      };
    case 'plan':
      return {
        steps: [
          { id: 1, title: 'Collect last 7d order data' },
          { id: 2, title: 'Filter SKUs by reorder threshold' },
          { id: 3, title: 'Draft PO and request approval' },
        ],
      };
    case 'llm_route':
      return { branch: ['urgent', 'normal', 'low'][r(0, 3)], reason: 'high churn risk' };
    case 'agent_converse':
      return { reply: 'Acknowledged. The reorder for SKU-A1029 was created at 38 units.', turns: r(2, 6) };
    case 'parallel_map':
      return { count: r(6, 24), results: Array.from({ length: r(6, 18) }, (_, i) => ({ i, ok: true })) };
    case 'loop_until':
      return { iterations: r(2, 5), converged: true };
    case 'knowledge_search':
      return { hits: r(2, 11), topSnippet: 'Per § 3.2, FBA SKUs must reserve 14d buffer over lead time.' };
    case 'memory_save':
      return { saved: true, key: node.params?.key ?? 'demo' };
    case 'email_send':
      return { messageId: `msg_${seed.slice(0, 10)}`, accepted: 1 };
    case 'webhook_emit':
      return { delivered: true, eventId: `evt_${seed.slice(0, 10)}` };
    case 'image_generate':
      return { url: `https://cdn.demo/img/${seed.slice(0, 8)}.png`, costUsd: 0.04 };
    case 'listing_generate':
      return { title: 'Cork Yoga Mat — Eco-Pro', bullets: 5, score: r(78, 96) / 100 };
    case 'amazon_sync_orders':
      return { synced: r(12, 220), newOrders: r(2, 38) };
    case 'amazon_sync_inventory':
      return { skus: r(40, 320), lowStock: r(0, 9) };
    case 'amazon_pull_report':
      return { reportId: `RP-${seed.slice(0, 8).toUpperCase()}`, rows: r(220, 4800) };
    case 'keyword_reverse_asin':
      return { keywords: r(80, 320), clusters: r(4, 12) };
    case 'review_mine':
      return { reviewsScanned: r(40, 320), themes: r(3, 9) };
    case 'ppc_autopilot_tick':
      return { decisions: r(2, 14), netAcosImpact: r(-12, -2) / 100 };
    case 'opportunity_scan':
      return { niches: r(3, 9), avgScore: r(58, 86) / 100 };
    case 'profit_rollup':
      return { skus: r(20, 220), totalProfitCents: r(120000, 880000) };
    case 'listing_audit':
      return { score: r(64, 94) / 100, fixes: r(2, 11) };
    default:
      return { ok: true };
  }
}

function synthInputs(node: FixtureNode): Record<string, any> {
  // Just echo params + a tiny env stub
  return {
    params: node.params ?? {},
    _ctx: { env: 'demo' },
  };
}

function durationFor(node: FixtureNode, seed: string): number {
  const r = (lo: number, hi: number) => rand(seed + ':d:' + node.id, lo, hi);
  switch (node.type) {
    case 'sleep':
      return (node.params?.seconds ?? 1) * 1000;
    case 'noop':
    case 'manual_input':
    case 'set_vars':
    case 'template':
    case 'branch':
    case 'switch':
    case 'assert':
      return r(20, 120);
    case 'http_request':
      return r(280, 1400);
    case 'llm_classify':
    case 'llm_extract':
    case 'llm_score':
      return r(1200, 3800);
    case 'llm_generate':
    case 'summarize':
    case 'reflect':
      return r(2800, 8400);
    case 'critic':
      return r(1600, 4200);
    case 'agent_loop':
      return r(8000, 28000);
    case 'agent_converse':
      return r(2200, 9800);
    case 'plan':
    case 'llm_route':
      return r(900, 2600);
    case 'parallel_map':
      return r(3200, 12400);
    case 'loop_until':
      return r(6000, 22000);
    case 'knowledge_search':
      return r(180, 920);
    case 'memory_save':
      return r(40, 220);
    case 'email_send':
    case 'webhook_emit':
      return r(140, 680);
    case 'image_generate':
      return r(3200, 9800);
    case 'listing_generate':
      return r(4200, 12800);
    case 'amazon_sync_orders':
    case 'amazon_sync_inventory':
    case 'amazon_pull_report':
      return r(4400, 18800);
    case 'keyword_reverse_asin':
      return r(8800, 24600);
    case 'review_mine':
      return r(6400, 19800);
    case 'ppc_autopilot_tick':
      return r(3200, 11800);
    case 'opportunity_scan':
      return r(12000, 38000);
    case 'profit_rollup':
      return r(4200, 12800);
    case 'listing_audit':
      return r(3800, 14400);
    default:
      return r(200, 1200);
  }
}

// ── Failure messages by node type ───────────────────────────────────────────

function failureFor(node: FixtureNode): string {
  switch (node.type) {
    case 'http_request':
      return 'HTTP 503 Service Unavailable after 3 retries (upstream provider)';
    case 'amazon_sync_orders':
    case 'amazon_sync_inventory':
    case 'amazon_pull_report':
      return 'Amazon SP-API 429 QuotaExceeded — retry-after 60s';
    case 'llm_classify':
    case 'llm_extract':
    case 'llm_score':
    case 'llm_generate':
    case 'summarize':
    case 'reflect':
    case 'critic':
    case 'agent_loop':
    case 'agent_converse':
      return 'Anthropic 529 overloaded_error — retried 2x';
    case 'assert':
      return 'Assertion failed: count > 0 (got 0)';
    case 'email_send':
      return 'SMTP relay rejected: recipient mailbox full';
    case 'webhook_emit':
      return 'Webhook delivery failed: connection reset by peer';
    case 'knowledge_search':
      return 'Vector index unavailable (Pinecone 5xx)';
    case 'parallel_map':
      return 'Parallel map: 3/12 children failed (continueOnError=false)';
    case 'loop_until':
      return 'Loop did not converge after 20 iterations';
    case 'opportunity_scan':
      return 'Opportunity Finder: niche enrichment timed out';
    case 'review_mine':
      return 'Review mining: source feed returned malformed JSON';
    case 'ppc_autopilot_tick':
      return 'PPC autopilot: campaign metadata stale, recommend re-sync';
    default:
      return `${node.type} failed: unexpected error during execution`;
  }
}

// ── Main fabricator ──────────────────────────────────────────────────────────

export function fabricateSteps(
  def: FixtureDefinition,
  runIdSeed: string,
  opts: FabricateOpts,
): FabricatedStep[] {
  const order = topoSort(def);
  const byId = new Map<string, FixtureNode>();
  for (const n of def.nodes) byId.set(n.id, n);

  const retryMap = new Map<string, number>();
  for (const r of opts.retryNodeIds ?? []) retryMap.set(r.nodeId, r.attempts);

  const steps: FabricatedStep[] = [];
  let cursor = opts.startedAt.getTime();
  let failed = false;
  let stopped = false;

  for (const nodeId of order) {
    if (failed || stopped) {
      // Mark remaining as pending (not started) — only for canceled/running we
      // want to record some "pending" so the UI shows partial progress.
      if (opts.outcome === 'canceled' || opts.outcome === 'running') {
        steps.push({
          nodeId,
          nodeType: byId.get(nodeId)!.type,
          status: 'pending',
          attempt: 1,
          inputs: null,
          outputs: null,
          errorMessage: null,
          startedAt: null,
          finishedAt: null,
          durationMs: null,
        });
      }
      continue;
    }

    const node = byId.get(nodeId)!;
    const seed = `${runIdSeed}:${nodeId}`;
    const baseDuration = durationFor(node, seed);
    const desiredAttempts = retryMap.get(nodeId) ?? 1;

    // Emit retry attempts (all failed) before the final
    for (let a = 1; a < desiredAttempts; a++) {
      const attemptStart = new Date(cursor);
      const attemptDur = Math.floor(baseDuration * 0.4);
      cursor += attemptDur + 250; // backoff gap
      steps.push({
        nodeId,
        nodeType: node.type,
        status: 'failed',
        attempt: a,
        inputs: synthInputs(node),
        outputs: null,
        errorMessage: failureFor(node),
        startedAt: attemptStart,
        finishedAt: new Date(attemptStart.getTime() + attemptDur),
        durationMs: attemptDur,
      });
    }

    const finalStart = new Date(cursor);

    // Is this the failing / stop node?
    const isFailNode = opts.failNodeId === nodeId;
    const isStopNode = opts.stopAtNodeId === nodeId;

    if (isStopNode && (opts.outcome === 'canceled' || opts.outcome === 'running')) {
      steps.push({
        nodeId,
        nodeType: node.type,
        status: opts.outcome === 'running' ? 'running' : 'failed',
        attempt: desiredAttempts,
        inputs: synthInputs(node),
        outputs: null,
        errorMessage: opts.outcome === 'canceled' ? 'Canceled by user signal' : null,
        startedAt: finalStart,
        finishedAt: opts.outcome === 'canceled' ? new Date(finalStart.getTime() + baseDuration / 2) : null,
        durationMs: opts.outcome === 'canceled' ? Math.floor(baseDuration / 2) : null,
      });
      cursor += Math.floor(baseDuration / 2);
      stopped = true;
      continue;
    }

    if (isFailNode && (opts.outcome === 'failed' || opts.outcome === 'timeout')) {
      const dur = opts.outcome === 'timeout' ? (node.params?.timeoutSec ?? 60) * 1000 : baseDuration;
      cursor += dur;
      steps.push({
        nodeId,
        nodeType: node.type,
        status: 'failed',
        attempt: desiredAttempts,
        inputs: synthInputs(node),
        outputs: null,
        errorMessage:
          opts.outcome === 'timeout'
            ? `Node timed out after ${(node.params?.timeoutSec ?? 60)}s`
            : failureFor(node),
        startedAt: finalStart,
        finishedAt: new Date(finalStart.getTime() + dur),
        durationMs: dur,
      });
      failed = true;
      continue;
    }

    // Successful step
    cursor += baseDuration;
    steps.push({
      nodeId,
      nodeType: node.type,
      status: 'succeeded',
      attempt: desiredAttempts,
      inputs: synthInputs(node),
      outputs: synthOutputs(node, seed),
      errorMessage: null,
      startedAt: finalStart,
      finishedAt: new Date(finalStart.getTime() + baseDuration),
      durationMs: baseDuration,
    });
  }

  return steps;
}

export function computeRunDuration(steps: FabricatedStep[]): number {
  const finishes = steps
    .map((s) => s.finishedAt?.getTime())
    .filter((t): t is number => typeof t === 'number');
  const starts = steps
    .map((s) => s.startedAt?.getTime())
    .filter((t): t is number => typeof t === 'number');
  if (!finishes.length || !starts.length) return 0;
  return Math.max(...finishes) - Math.min(...starts);
}

export function computeRunFinishedAt(steps: FabricatedStep[]): Date | null {
  const finishes = steps
    .map((s) => s.finishedAt?.getTime())
    .filter((t): t is number => typeof t === 'number');
  if (!finishes.length) return null;
  return new Date(Math.max(...finishes));
}
