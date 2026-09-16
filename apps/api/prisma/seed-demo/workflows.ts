/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — Stream G: Workflows.
//
// Seeds 8 named demo workflows (with their v1 WorkflowVersion + triggers)
// plus ~30 WorkflowRun rows across statuses, and 3-7 WorkflowStepRun rows
// per run fabricated by the step-trace-builder helper.
//
// Signature: seedWorkflows(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient, Prisma } from '@prisma/client';
import type { WorkflowRunStatus } from '@prisma/client';
import {
  fabricateSteps,
  computeRunDuration,
  computeRunFinishedAt,
  type FixtureDefinition,
} from './workflow-fixtures/step-trace-builder';

// ── Deterministic UUID helper (same shape as other streams) ─────────────────

function stableUuid(tenantId: string, slug: string): string {
  const ns = tenantId.replace(/-/g, '').slice(0, 8);
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  for (let i = 0; i < slug.length; i++) {
    h1 ^= slug.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= slug.charCodeAt(i);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (
    `${ns}-${(h1 >>> 16).toString(16).padStart(4, '0')}-` +
    `${(h1 & 0xffff).toString(16).padStart(4, '0')}-` +
    `${(h2 >>> 16).toString(16).padStart(4, '0')}-` +
    `${((h2 & 0xffff).toString(16).padStart(4, '0') + slug.length.toString(16).padStart(8, '0')).slice(0, 12)}`
  );
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

// ── Workflow specs (8 named demo workflows) ─────────────────────────────────

type TriggerSpec =
  | { kind: 'manual'; config?: Record<string, unknown> }
  | { kind: 'cron'; cron: string; config?: Record<string, unknown> }
  | { kind: 'event'; eventKey: string; config?: Record<string, unknown> };

interface WorkflowSpec {
  slug: string;
  name: string;
  description: string;
  trigger: TriggerSpec;
  definition: FixtureDefinition;
}

const WORKFLOWS: ReadonlyArray<WorkflowSpec> = [
  {
    slug: 'wf-daily-bsr-digest',
    name: 'Daily BSR Digest',
    description: '每天拉一次 BSR 数据，识别波动大的 SKU，并把摘要邮件发给运营负责人。',
    trigger: { kind: 'cron', cron: '@daily' },
    definition: {
      nodes: [
        { id: 'fetch_bsr', type: 'amazon_pull_report', label: '拉取 BSR 报表', params: { reportType: 'GET_SALES_AND_TRAFFIC', lookbackDays: 1 } },
        { id: 'score_change', type: 'transform', label: '计算变化率', params: { expr: 'pct_change(prev, curr)' } },
        { id: 'format_email', type: 'summarize', label: '格式化邮件正文', params: { model: 'sonnet', maxWords: 280, style: 'BSR digest' } },
        { id: 'send_email', type: 'email_send', label: '发送邮件', params: { to_email: 'ops@neptune.local', subject: '[BSR 日报] Top 变动 SKU' } },
      ],
      edges: [
        { from: 'fetch_bsr', to: 'score_change' },
        { from: 'score_change', to: 'format_email' },
        { from: 'format_email', to: 'send_email' },
      ],
    },
  },
  {
    slug: 'wf-new-review-reply',
    name: 'New Review → Urgent Reply',
    description: '监听新评论事件，负面评论自动生成回复草稿并通知运营。',
    trigger: { kind: 'event', eventKey: 'review.created' },
    definition: {
      nodes: [
        { id: 'classify_sentiment', type: 'llm_classify', label: '分类情绪', params: { text: '{{trigger.payload.review_body}}', categories: ['positive', 'neutral', 'negative'] } },
        { id: 'is_negative', type: 'branch', label: '是否负面', params: { expr: 'classify_sentiment.outputs.label == "negative"' } },
        { id: 'draft_reply', type: 'llm_generate', label: '生成回复草稿', params: { model: 'sonnet', prompt: '为以下负面评论生成礼貌、有同理心的回复:{{trigger.payload.review_body}}' } },
        { id: 'notify_user', type: 'email_send', label: '通知运营', params: { to_email: 'ops@neptune.local', subject: '[紧急] 新负面评论需回复', body: '{{draft_reply.outputs.text}}' } },
      ],
      edges: [
        { from: 'classify_sentiment', to: 'is_negative' },
        { from: 'is_negative', to: 'draft_reply', when: 'classify_sentiment.outputs.label == "negative"' },
        { from: 'draft_reply', to: 'notify_user' },
      ],
    },
  },
  {
    slug: 'wf-listing-auto-refresh',
    name: 'Listing Auto-Refresh',
    description: '人工触发：拉取 listing，评分，低于阈值自动改写并提交。',
    trigger: { kind: 'manual' },
    definition: {
      nodes: [
        { id: 'pull_listing', type: 'http_request', label: '拉取 Listing', params: { url: 'https://sp-api/listings/{{inputs.asin}}', method: 'GET' } },
        { id: 'llm_critic', type: 'critic', label: 'LLM 审查', params: { rubric: 'listing_quality_v2' } },
        { id: 'low_score', type: 'branch', label: '是否低分', params: { expr: 'llm_critic.outputs.score < 0.70' } },
        { id: 'regenerate_copy', type: 'listing_generate', label: '改写文案', params: { asin: '{{inputs.asin}}', tone: 'benefit_led' } },
        { id: 'submit_listing', type: 'http_request', label: '提交 Listing', params: { url: 'https://sp-api/listings/{{inputs.asin}}', method: 'PUT' } },
      ],
      edges: [
        { from: 'pull_listing', to: 'llm_critic' },
        { from: 'llm_critic', to: 'low_score' },
        { from: 'low_score', to: 'regenerate_copy', when: 'llm_critic.outputs.score < 0.70' },
        { from: 'regenerate_copy', to: 'submit_listing' },
      ],
    },
  },
  {
    slug: 'wf-weekly-profit-rollup',
    name: 'Weekly Profit Rollup',
    description: '每周一汇总利润，生成 LLM 摘要并邮件给 admin。',
    trigger: { kind: 'cron', cron: '@weekly' },
    definition: {
      nodes: [
        { id: 'aggregate_profit', type: 'profit_rollup', label: '汇总利润', params: { period: 'w', lookbackWeeks: 1 } },
        { id: 'llm_summarize', type: 'summarize', label: 'LLM 摘要', params: { model: 'sonnet', maxWords: 360, style: '周利润摘要' } },
        { id: 'email_send', type: 'email_send', label: '发邮件给 admin', params: { to_email: 'admin@neptune.local', subject: '[周报] 利润汇总' } },
      ],
      edges: [
        { from: 'aggregate_profit', to: 'llm_summarize' },
        { from: 'llm_summarize', to: 'email_send' },
      ],
    },
  },
  {
    slug: 'wf-ppc-autopilot',
    name: 'PPC Autopilot',
    description: '每小时拉一次广告报告，LLM 路由判定动作，自动调整出价。',
    trigger: { kind: 'cron', cron: '@hourly' },
    definition: {
      nodes: [
        { id: 'pull_ads_report', type: 'amazon_pull_report', label: '拉广告报表', params: { reportType: 'sponsoredProductsAdvertisedProduct', lookbackDays: 1 } },
        { id: 'llm_route', type: 'llm_route', label: 'LLM 路由', params: { categories: ['raise_bid', 'lower_bid', 'pause', 'hold'] } },
        { id: 'adjust_bids', type: 'ppc_autopilot_tick', label: '应用决策', params: { goalId: '{{inputs.goal_id}}', dryRun: false } },
      ],
      edges: [
        { from: 'pull_ads_report', to: 'llm_route' },
        { from: 'llm_route', to: 'adjust_bids' },
      ],
    },
  },
  {
    slug: 'wf-refund-saga',
    name: 'Refund Saga',
    description: '退款请求事件触发：try_catch 包裹 verify → issue → record，失败发回退邮件。',
    trigger: { kind: 'event', eventKey: 'refund.requested' },
    definition: {
      nodes: [
        { id: 'try_root', type: 'try_catch', label: 'Refund saga try/catch', params: { scope: 'refund' } },
        { id: 'verify', type: 'http_request', label: '验证退款资格', params: { url: 'https://sp-api/orders/{{trigger.payload.order_id}}/eligibility' } },
        { id: 'issue', type: 'http_request', label: '发起退款', params: { url: 'https://sp-api/orders/{{trigger.payload.order_id}}/refund', method: 'POST' } },
        { id: 'record', type: 'memory_save', label: '记录到知识库', params: { key: 'refund:{{trigger.payload.order_id}}' } },
        { id: 'email_confirmation', type: 'email_send', label: '发确认邮件', params: { to_email: '{{trigger.payload.buyer_email}}', subject: '退款已处理' } },
      ],
      edges: [
        { from: 'try_root', to: 'verify' },
        { from: 'verify', to: 'issue' },
        { from: 'issue', to: 'record' },
        { from: 'record', to: 'email_confirmation' },
      ],
    },
  },
  {
    slug: 'wf-inventory-reorder',
    name: 'Inventory Reorder',
    description: '每天检查库存，低于阈值自动生成 PO 并通知供应商。',
    trigger: { kind: 'cron', cron: '@daily' },
    definition: {
      nodes: [
        { id: 'check_stock', type: 'amazon_sync_inventory', label: '同步库存', params: {} },
        { id: 'below_threshold', type: 'branch', label: '是否低于阈值', params: { expr: 'check_stock.outputs.lowStock > 0' } },
        { id: 'create_po', type: 'http_request', label: '创建采购单', params: { url: 'https://erp/po', method: 'POST' } },
        { id: 'notify_supplier', type: 'email_send', label: '通知供应商', params: { to_email: 'supplier@example.com', subject: '新 PO 已生成' } },
      ],
      edges: [
        { from: 'check_stock', to: 'below_threshold' },
        { from: 'below_threshold', to: 'create_po', when: 'check_stock.outputs.lowStock > 0' },
        { from: 'create_po', to: 'notify_supplier' },
      ],
    },
  },
  {
    slug: 'wf-opportunity-weekly-scan',
    name: 'Opportunity Weekly Scan',
    description: '每周扫描机会赛道，给 Top 3 niche 生成 brief，并通过通知中心推送。',
    trigger: { kind: 'cron', cron: '@weekly' },
    definition: {
      nodes: [
        { id: 'scan', type: 'opportunity_scan', label: '机会扫描', params: { seedQuery: '{{inputs.seed_query}}', marketplace: '{{inputs.marketplace}}' } },
        { id: 'top3', type: 'aggregate', label: 'Top 3', params: { op: 'top_n', key: 'item.scoreOverall', n: 3 } },
        { id: 'brief', type: 'parallel_map', label: '并行生成 brief', params: { array: '{{top3.outputs.items}}', concurrency: 3, child: { type: 'summarize', params: { model: 'sonnet' } } } },
        { id: 'notification', type: 'webhook_emit', label: '推通知', params: { eventKey: 'opportunity.weekly_brief' } },
      ],
      edges: [
        { from: 'scan', to: 'top3' },
        { from: 'top3', to: 'brief' },
        { from: 'brief', to: 'notification' },
      ],
    },
  },
];

// ── Run plan (~30 runs across 8 workflows, mixed statuses) ──────────────────

interface RunSpec {
  workflowSlug: string;
  /** seed runs over a 14-day window */
  daysAgo: number;
  outcome: WorkflowRunStatus;
  /** which node to fail at (when outcome=failed/timeout) */
  failNodeIdx?: number;
  /** which node to stop at (when outcome=canceled/running) */
  stopAtIdx?: number;
  /** retry policy override per node idx */
  retries?: Array<{ idx: number; attempts: number }>;
}

/**
 * Distribution across ~30 runs:
 *   succeeded ~60% (18)
 *   failed    ~25% (8)
 *   running    ~5% (2)
 *   queued     ~5% (2)
 *   timeout    ~5% (2)
 * Spread roughly evenly across the 8 workflows over the last 14 days.
 */
const RUNS: ReadonlyArray<RunSpec> = [
  // Daily BSR Digest — frequent, mostly succeeded
  { workflowSlug: 'wf-daily-bsr-digest', daysAgo: 0.2, outcome: 'succeeded' },
  { workflowSlug: 'wf-daily-bsr-digest', daysAgo: 1.2, outcome: 'succeeded' },
  { workflowSlug: 'wf-daily-bsr-digest', daysAgo: 2.2, outcome: 'failed', failNodeIdx: 0, retries: [{ idx: 0, attempts: 3 }] },
  { workflowSlug: 'wf-daily-bsr-digest', daysAgo: 3.2, outcome: 'succeeded' },
  { workflowSlug: 'wf-daily-bsr-digest', daysAgo: 5.2, outcome: 'timeout', failNodeIdx: 2 },

  // New Review → Urgent Reply — event, mixed
  { workflowSlug: 'wf-new-review-reply', daysAgo: 0.3, outcome: 'succeeded' },
  { workflowSlug: 'wf-new-review-reply', daysAgo: 2.5, outcome: 'succeeded' },
  { workflowSlug: 'wf-new-review-reply', daysAgo: 4.8, outcome: 'failed', failNodeIdx: 2 },
  { workflowSlug: 'wf-new-review-reply', daysAgo: 7.1, outcome: 'succeeded' },

  // Listing Auto-Refresh — manual, a few runs
  { workflowSlug: 'wf-listing-auto-refresh', daysAgo: 1.5, outcome: 'succeeded' },
  { workflowSlug: 'wf-listing-auto-refresh', daysAgo: 6.0, outcome: 'running', stopAtIdx: 1 },
  { workflowSlug: 'wf-listing-auto-refresh', daysAgo: 9.5, outcome: 'succeeded' },

  // Weekly Profit Rollup — weekly cadence
  { workflowSlug: 'wf-weekly-profit-rollup', daysAgo: 0.6, outcome: 'succeeded' },
  { workflowSlug: 'wf-weekly-profit-rollup', daysAgo: 7.6, outcome: 'succeeded' },
  { workflowSlug: 'wf-weekly-profit-rollup', daysAgo: 13.6, outcome: 'failed', failNodeIdx: 1 },

  // PPC Autopilot — hourly cadence (just a sample window)
  { workflowSlug: 'wf-ppc-autopilot', daysAgo: 0.1, outcome: 'succeeded' },
  { workflowSlug: 'wf-ppc-autopilot', daysAgo: 0.5, outcome: 'succeeded' },
  { workflowSlug: 'wf-ppc-autopilot', daysAgo: 1.8, outcome: 'timeout', failNodeIdx: 1 },
  { workflowSlug: 'wf-ppc-autopilot', daysAgo: 3.4, outcome: 'queued' },

  // Refund Saga — event driven
  { workflowSlug: 'wf-refund-saga', daysAgo: 0.7, outcome: 'succeeded' },
  { workflowSlug: 'wf-refund-saga', daysAgo: 2.9, outcome: 'failed', failNodeIdx: 2, retries: [{ idx: 2, attempts: 2 }] },
  { workflowSlug: 'wf-refund-saga', daysAgo: 5.5, outcome: 'succeeded' },
  { workflowSlug: 'wf-refund-saga', daysAgo: 10.2, outcome: 'succeeded' },

  // Inventory Reorder — daily
  { workflowSlug: 'wf-inventory-reorder', daysAgo: 0.4, outcome: 'succeeded' },
  { workflowSlug: 'wf-inventory-reorder', daysAgo: 1.4, outcome: 'succeeded' },
  { workflowSlug: 'wf-inventory-reorder', daysAgo: 4.4, outcome: 'failed', failNodeIdx: 2 },
  { workflowSlug: 'wf-inventory-reorder', daysAgo: 8.4, outcome: 'succeeded' },

  // Opportunity Weekly Scan — weekly
  { workflowSlug: 'wf-opportunity-weekly-scan', daysAgo: 0.9, outcome: 'running', stopAtIdx: 2 },
  { workflowSlug: 'wf-opportunity-weekly-scan', daysAgo: 7.9, outcome: 'succeeded' },
  { workflowSlug: 'wf-opportunity-weekly-scan', daysAgo: 12.0, outcome: 'queued' },
];

// ── Trigger seeded input by workflow ────────────────────────────────────────

function defaultInputsFor(slug: string): Record<string, unknown> {
  switch (slug) {
    case 'wf-listing-auto-refresh':
      return { asin: 'B0CORKMAT01' };
    case 'wf-ppc-autopilot':
      return { goal_id: 'goal-cork-yoga' };
    case 'wf-opportunity-weekly-scan':
      return { seed_query: 'cork yoga mat', marketplace: 'US' };
    default:
      return {};
  }
}

function triggeredByFor(trigger: TriggerSpec, daysAgoVal: number): string {
  switch (trigger.kind) {
    case 'manual':
      return 'user:admin@neptune.local';
    case 'cron':
      return `cron:${trigger.cron}`;
    case 'event':
      return `event:${trigger.eventKey}#${Math.floor((Date.now() - daysAgoVal * 86400_000) / 1000)}`;
  }
}

// ── Main entrypoint ─────────────────────────────────────────────────────────

interface Ctx {
  tenantId: string;
  userId: string;
}

export async function seedWorkflows(prisma: PrismaClient, ctx: Ctx): Promise<void> {
  console.log(
    `[workflows] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`,
  );

  let wfCount = 0;
  let versionCount = 0;
  let triggerCount = 0;
  let runCount = 0;
  let stepCount = 0;

  // 1. Upsert each workflow + v1 version + trigger
  const workflowIdBySlug = new Map<string, string>();
  const versionIdBySlug = new Map<string, string>();

  for (const spec of WORKFLOWS) {
    try {
      const workflowId = stableUuid(ctx.tenantId, spec.slug);
      const versionId = stableUuid(ctx.tenantId, `${spec.slug}-v1`);
      const triggerId = stableUuid(ctx.tenantId, `${spec.slug}-trigger`);

      await prisma.workflow.upsert({
        where: { id: workflowId },
        create: {
          id: workflowId,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          name: spec.name,
          description: spec.description,
          status: 'active',
          activeVersion: 1,
          createdAt: daysAgo(20),
        },
        update: {
          name: spec.name,
          description: spec.description,
          status: 'active',
        },
      });
      wfCount++;

      await prisma.workflowVersion.upsert({
        where: { id: versionId },
        create: {
          id: versionId,
          workflowId,
          version: 1,
          definition: spec.definition as unknown as Prisma.InputJsonValue,
          createdBy: ctx.userId,
          createdAt: daysAgo(20),
        },
        update: {
          definition: spec.definition as unknown as Prisma.InputJsonValue,
        },
      });
      versionCount++;

      // Trigger
      const triggerConfig: Record<string, unknown> = (() => {
        switch (spec.trigger.kind) {
          case 'manual':
            return { ...(spec.trigger.config ?? {}) };
          case 'cron':
            return { cron: spec.trigger.cron, ...(spec.trigger.config ?? {}) };
          case 'event':
            return { eventKey: spec.trigger.eventKey, ...(spec.trigger.config ?? {}) };
        }
      })();
      await prisma.workflowTrigger.upsert({
        where: { id: triggerId },
        create: {
          id: triggerId,
          workflowId,
          kind: spec.trigger.kind,
          config: triggerConfig as unknown as Prisma.InputJsonValue,
          enabled: true,
          createdAt: daysAgo(20),
        },
        update: {
          config: triggerConfig as unknown as Prisma.InputJsonValue,
          enabled: true,
        },
      });
      triggerCount++;

      workflowIdBySlug.set(spec.slug, workflowId);
      versionIdBySlug.set(spec.slug, versionId);
    } catch (e) {
      console.warn(`  [workflows] workflow skip ${spec.slug}: ${(e as Error).message}`);
    }
  }
  console.log(
    `  [workflows] upserted: ${wfCount} workflows, ${versionCount} versions, ${triggerCount} triggers`,
  );

  // 2. Seed runs + step rows
  let lastRunAtBySlug = new Map<string, { at: Date; status: WorkflowRunStatus }>();

  for (let ri = 0; ri < RUNS.length; ri++) {
    const r = RUNS[ri];
    const spec = WORKFLOWS.find((w) => w.slug === r.workflowSlug);
    if (!spec) continue;
    const workflowId = workflowIdBySlug.get(r.workflowSlug);
    const versionId = versionIdBySlug.get(r.workflowSlug);
    if (!workflowId || !versionId) continue;

    const runId = stableUuid(ctx.tenantId, `${r.workflowSlug}-run-${ri}`);
    const createdAt = daysAgo(r.daysAgo);

    // queued runs never started
    if (r.outcome === 'queued') {
      try {
        await prisma.workflowRun.upsert({
          where: { id: runId },
          create: {
            id: runId,
            workflowId,
            versionId,
            tenantId: ctx.tenantId,
            triggeredBy: triggeredByFor(spec.trigger, r.daysAgo),
            status: 'queued',
            inputs: defaultInputsFor(r.workflowSlug) as unknown as Prisma.InputJsonValue,
            createdAt,
          },
          update: { status: 'queued' },
        });
        runCount++;
        const prev = lastRunAtBySlug.get(r.workflowSlug);
        if (!prev || prev.at < createdAt) {
          lastRunAtBySlug.set(r.workflowSlug, { at: createdAt, status: 'queued' });
        }
      } catch (e) {
        console.warn(`  [workflows] queued run skip ${runId}: ${(e as Error).message}`);
      }
      continue;
    }

    // For everything else, fabricate steps with the helper
    const startedAt = createdAt;
    const failNodeId =
      r.failNodeIdx !== undefined ? spec.definition.nodes[r.failNodeIdx]?.id : undefined;
    const stopAtNodeId =
      r.stopAtIdx !== undefined ? spec.definition.nodes[r.stopAtIdx]?.id : undefined;
    const retryNodeIds = (r.retries ?? [])
      .map((rr) => {
        const id = spec.definition.nodes[rr.idx]?.id;
        return id ? { nodeId: id, attempts: rr.attempts } : null;
      })
      .filter((x): x is { nodeId: string; attempts: number } => x !== null);

    const steps = fabricateSteps(spec.definition, runId, {
      startedAt,
      outcome: r.outcome,
      failNodeId,
      stopAtNodeId,
      retryNodeIds,
    });

    const durationMs = computeRunDuration(steps);
    const finishedAt =
      r.outcome === 'running'
        ? null
        : computeRunFinishedAt(steps) ?? new Date(startedAt.getTime() + durationMs);

    const runErrorMessage =
      r.outcome === 'failed' || r.outcome === 'timeout'
        ? steps.find((s) => s.status === 'failed')?.errorMessage ?? 'Run failed'
        : null;

    try {
      await prisma.workflowRun.upsert({
        where: { id: runId },
        create: {
          id: runId,
          workflowId,
          versionId,
          tenantId: ctx.tenantId,
          triggeredBy: triggeredByFor(spec.trigger, r.daysAgo),
          status: r.outcome,
          inputs: defaultInputsFor(r.workflowSlug) as unknown as Prisma.InputJsonValue,
          outputs:
            r.outcome === 'succeeded'
              ? ({ ok: true, summary: `${spec.name} completed` } as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          errorMessage: runErrorMessage,
          startedAt,
          finishedAt,
          durationMs: r.outcome === 'running' ? null : durationMs,
          createdAt,
        },
        update: {
          status: r.outcome,
          startedAt,
          finishedAt,
          durationMs: r.outcome === 'running' ? null : durationMs,
          errorMessage: runErrorMessage,
        },
      });
      runCount++;

      // Step rows
      for (const s of steps) {
        try {
          await prisma.workflowStepRun.upsert({
            where: {
              runId_nodeId_attempt: {
                runId,
                nodeId: s.nodeId,
                attempt: s.attempt,
              },
            },
            create: {
              runId,
              nodeId: s.nodeId,
              nodeType: s.nodeType,
              status: s.status,
              attempt: s.attempt,
              inputs:
                s.inputs === null
                  ? Prisma.JsonNull
                  : (s.inputs as unknown as Prisma.InputJsonValue),
              outputs:
                s.outputs === null
                  ? Prisma.JsonNull
                  : (s.outputs as unknown as Prisma.InputJsonValue),
              errorMessage: s.errorMessage,
              startedAt: s.startedAt,
              finishedAt: s.finishedAt,
              durationMs: s.durationMs,
            },
            update: {
              status: s.status,
              outputs:
                s.outputs === null
                  ? Prisma.JsonNull
                  : (s.outputs as unknown as Prisma.InputJsonValue),
              errorMessage: s.errorMessage,
              finishedAt: s.finishedAt,
              durationMs: s.durationMs,
            },
          });
          stepCount++;
        } catch (e) {
          console.warn(
            `  [workflows] step skip ${runId}/${s.nodeId}#${s.attempt}: ${(e as Error).message}`,
          );
        }
      }

      const prev = lastRunAtBySlug.get(r.workflowSlug);
      if (!prev || prev.at < createdAt) {
        lastRunAtBySlug.set(r.workflowSlug, { at: createdAt, status: r.outcome });
      }
    } catch (e) {
      console.warn(`  [workflows] run skip ${runId}: ${(e as Error).message}`);
    }
  }

  // 3. Backfill lastRunAt / lastRunStatus on the parent Workflow rows
  for (const [slug, last] of lastRunAtBySlug.entries()) {
    const workflowId = workflowIdBySlug.get(slug);
    if (!workflowId) continue;
    try {
      await prisma.workflow.update({
        where: { id: workflowId },
        data: {
          lastRunAt: last.at,
          lastRunStatus: last.status,
        },
      });
    } catch (e) {
      console.warn(`  [workflows] lastRun backfill skip ${slug}: ${(e as Error).message}`);
    }
  }

  console.log(
    `[workflows] DONE workflows=${wfCount} versions=${versionCount} triggers=${triggerCount} runs=${runCount} steps=${stepCount}`,
  );
}
