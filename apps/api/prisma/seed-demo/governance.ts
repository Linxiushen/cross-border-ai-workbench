/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — stream D: Governance.
//
// Populates the seven governance models that power the "Trust & Safety" demo
// surfaces: approval policies + pending/approved/denied requests, monthly
// budget caps + alert firings, per-tool rate-limit quotas + violations, and
// the platform-wide audit log feed.
//
// All seeds are idempotent: rows are keyed on a stable UUID v5-ish hash derived
// from the tenantId slice + a logical name. Re-running the seed will upsert
// rather than duplicate. Models that don't have a natural composite unique key
// (QuotaViolation, BudgetAlertFired, AuditLog) use a deterministic id slot.
//
// Signature: seedGovernance(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient, Prisma } from '@prisma/client';

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic id helper. We want re-runs to be idempotent across all
// models, but most governance tables don't have a composite unique key we
// can upsert by. So we synthesize a UUID from the tenant id + a logical slug.
//
// The format is purely cosmetic — Prisma's @db.Uuid validator only checks the
// shape (8-4-4-4-12 hex). We pad with zeros so any short slug produces a
// well-formed UUID. Not cryptographically meaningful — just stable.
// ─────────────────────────────────────────────────────────────────────────────
function stableUuid(tenantId: string, slug: string): string {
  // tenantId is already a UUID; take its first 8 hex chars as the namespace.
  const ns = tenantId.replace(/-/g, '').slice(0, 8);
  // Hash the slug into a hex string (FNV-1a 32-bit, run twice for 64 bits).
  let h1 = 0x811c9dc5;
  let h2 = 0xdeadbeef;
  for (let i = 0; i < slug.length; i++) {
    h1 ^= slug.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= slug.charCodeAt(i);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const a = ns;
  const b = (h1 >>> 16).toString(16).padStart(4, '0');
  const c = (h1 & 0xffff).toString(16).padStart(4, '0');
  const d = (h2 >>> 16).toString(16).padStart(4, '0');
  const e = ((h2 & 0xffff).toString(16).padStart(4, '0') + slug.length.toString(16).padStart(8, '0')).slice(0, 12);
  return `${a}-${b}-${c}-${d}-${e}`;
}

// Convenience: subtract N days/hours/minutes from now and return a Date.
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
const hoursAgo = (n: number) => new Date(Date.now() - n * 60 * 60 * 1000);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60 * 1000);
const daysFromNow = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

// Current YYYY-MM stamp — used as the "period" column on BudgetAlertFired.
function currentPeriod(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Pick a deterministic element from an array based on an index hash.
// We avoid Math.random() so reseed output is byte-stable.
function pick<T>(arr: readonly T[], idx: number): T {
  return arr[idx % arr.length];
}

// ─────────────────────────────────────────────────────────────────────────────
// Data shapes (kept as readonly const arrays at the top so the seed body
// reads as a thin orchestration layer).
// ─────────────────────────────────────────────────────────────────────────────

interface PolicySpec {
  slug: string;
  target: string;
  threshold: Prisma.JsonValue | null;
  enabled: boolean;
  description: string; // for log lines only
}

const APPROVAL_POLICIES: readonly PolicySpec[] = [
  {
    slug: 'policy-publish-listing',
    target: 'publish_listing',
    threshold: null,
    enabled: true,
    description: 'All marketplace listings require human approval before publish.',
  },
  {
    slug: 'policy-send-email',
    target: 'send_email',
    threshold: { recipientsAbove: 100, allowedDomains: ['neptune-demo.com'] },
    enabled: true,
    description: 'Bulk emails (>100 recipients) require approval.',
  },
  {
    slug: 'policy-spend-over-usd',
    target: 'spend_over_usd',
    threshold: { amount: 10, currency: 'USD' },
    enabled: true,
    description: 'Any agent spend over $10 USD per call needs approval.',
  },
  {
    slug: 'policy-delete-data',
    target: 'delete_data',
    threshold: { scopes: ['products', 'customers', 'orders'] },
    enabled: true,
    description: 'Hard-delete of tenant data is gated on manual review.',
  },
  {
    slug: 'policy-webhook-create',
    target: 'webhook_create',
    threshold: { allowOutbound: false },
    enabled: true,
    description: 'New outbound webhooks need approval (data-exfil guard).',
  },
  {
    slug: 'policy-impersonate-user',
    target: 'impersonate_user',
    threshold: null,
    enabled: false, // kept as a record but disabled by default for demo
    description: 'Support-impersonation flow — disabled in demo by default.',
  },
];

interface ApprovalRequestSpec {
  slug: string;
  target: string;
  payload: Prisma.JsonValue;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  ageDays: number; // request age
  reason?: string;
  expiresInDays: number;
}

const APPROVAL_REQUESTS: readonly ApprovalRequestSpec[] = [
  {
    slug: 'req-publish-yoga-mat-001',
    target: 'publish_listing',
    payload: {
      sku: 'YOGA-MAT-CORK-72X24',
      title: 'Eco-Friendly Cork Yoga Mat 72"x24" — Non-Slip Natural Rubber Base',
      marketplace: 'US',
      priceUsd: 49.99,
      images: 7,
      bullets: 5,
    },
    status: 'pending',
    ageDays: 0,
    expiresInDays: 7,
  },
  {
    slug: 'req-publish-knife-block-002',
    target: 'publish_listing',
    payload: {
      sku: 'KNIFE-BLOCK-DAMASCUS-8PC',
      title: 'Damascus Steel 8-Piece Chef Knife Block Set with Walnut Stand',
      marketplace: 'US',
      priceUsd: 189.0,
      images: 9,
      bullets: 5,
    },
    status: 'approved',
    ageDays: 2,
    reason: 'Looks good — pricing aligns with competitor median ($175-$220 band).',
    expiresInDays: 7,
  },
  {
    slug: 'req-send-email-launch-003',
    target: 'send_email',
    payload: {
      subject: 'Your spring restock is here — 15% off cork mats this week',
      audienceSegment: 'past_yoga_buyers',
      recipientCount: 4821,
      fromAddress: 'hello@neptune-demo.com',
      providerHint: 'sendgrid',
    },
    status: 'pending',
    ageDays: 0,
    expiresInDays: 3,
  },
  {
    slug: 'req-send-email-blast-004',
    target: 'send_email',
    payload: {
      subject: 'BLACK FRIDAY — 70% OFF EVERYTHING — TODAY ONLY',
      audienceSegment: 'all_users',
      recipientCount: 38400,
      fromAddress: 'deals@neptune-demo.com',
      providerHint: 'sendgrid',
    },
    status: 'denied',
    ageDays: 1,
    reason: 'Discount % violates MAP policy with three of our brand partners.',
    expiresInDays: 3,
  },
  {
    slug: 'req-spend-ads-005',
    target: 'spend_over_usd',
    payload: {
      action: 'launch_ppc_campaign',
      campaignName: 'Cork Yoga Mat — Phrase Match Q2',
      dailyBudgetUsd: 45,
      durationDays: 30,
      estimatedSpendUsd: 1350,
    },
    status: 'approved',
    ageDays: 5,
    reason: 'Within Q2 ad budget envelope. Approved at $45/day cap.',
    expiresInDays: 14,
  },
  {
    slug: 'req-spend-bulk-006',
    target: 'spend_over_usd',
    payload: {
      action: 'bulk_keyword_research',
      estimatedSpendUsd: 240,
      provider: 'helium10',
      seedCount: 1200,
    },
    status: 'pending',
    ageDays: 0,
    expiresInDays: 7,
  },
  {
    slug: 'req-delete-customers-007',
    target: 'delete_data',
    payload: {
      resource: 'customers',
      scope: 'pre_2022_inactive',
      estimatedRowCount: 14802,
      reason: 'GDPR data-retention purge — pre-2022 dormant accounts.',
    },
    status: 'approved',
    ageDays: 3,
    reason: 'Reviewed retention policy; matches our 36-month dormancy rule.',
    expiresInDays: 30,
  },
  {
    slug: 'req-delete-products-008',
    target: 'delete_data',
    payload: {
      resource: 'products',
      scope: 'discontinued_skus',
      estimatedRowCount: 47,
      reason: 'Sunset Q1 capsule collection.',
    },
    status: 'denied',
    ageDays: 4,
    reason: 'Soft-delete (set status=archived) instead — preserves order history.',
    expiresInDays: 30,
  },
  {
    slug: 'req-webhook-zapier-009',
    target: 'webhook_create',
    payload: {
      url: 'https://hooks.zapier.com/hooks/catch/8429301/abcd1234/',
      events: ['order.created', 'order.fulfilled'],
      requestedBy: 'ops@neptune-demo.com',
    },
    status: 'pending',
    ageDays: 0,
    expiresInDays: 7,
  },
  {
    slug: 'req-publish-pet-bed-010',
    target: 'publish_listing',
    payload: {
      sku: 'PET-BED-ORTHO-LG',
      title: 'Orthopedic Memory Foam Dog Bed Large — Joint Support for Senior Dogs',
      marketplace: 'US',
      priceUsd: 79.0,
      images: 6,
      bullets: 5,
    },
    status: 'expired',
    ageDays: 10,
    reason: 'Auto-expired — reviewer did not respond within SLA.',
    expiresInDays: -3, // already past
  },
];

interface BudgetSpec {
  slug: string;
  periodKind: 'month' | 'quarter';
  monthlyLimitUsd: number;
  alertThresholds: number[];
  notifyEmails: string[];
}

const TENANT_BUDGETS: readonly BudgetSpec[] = [
  {
    slug: 'budget-monthly-default',
    periodKind: 'month',
    monthlyLimitUsd: 50,
    alertThresholds: [50, 80, 100],
    notifyEmails: ['finance@neptune-demo.com', 'ops@neptune-demo.com'],
  },
  {
    slug: 'budget-quarterly-stretch',
    periodKind: 'quarter',
    monthlyLimitUsd: 200, // monthlyLimitUsd is the field name even for quarterly buckets
    alertThresholds: [60, 85, 100],
    notifyEmails: ['cfo@neptune-demo.com'],
  },
];

interface BudgetAlertSpec {
  slug: string;
  budgetSlug: string;
  level: number;
  period: string;
  ageDays: number;
}

const BUDGET_ALERTS: readonly BudgetAlertSpec[] = [
  { slug: 'alert-50-current', budgetSlug: 'budget-monthly-default', level: 50, period: currentPeriod(), ageDays: 9 },
  { slug: 'alert-80-current', budgetSlug: 'budget-monthly-default', level: 80, period: currentPeriod(), ageDays: 3 },
  {
    slug: 'alert-50-last-month',
    budgetSlug: 'budget-monthly-default',
    level: 50,
    period: currentPeriod(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)),
    ageDays: 32,
  },
  {
    slug: 'alert-100-last-month',
    budgetSlug: 'budget-monthly-default',
    level: 100,
    period: currentPeriod(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)),
    ageDays: 28,
  },
];

interface QuotaPolicySpec {
  slug: string;
  target: string;
  windowSeconds: number;
  maxCalls: number;
  currentWindow: Prisma.JsonValue;
}

const QUOTA_POLICIES: readonly QuotaPolicySpec[] = [
  {
    slug: 'quota-image-gen',
    target: 'image_gen',
    windowSeconds: 3600,
    maxCalls: 50,
    currentWindow: { startedAt: hoursAgo(0.5).toISOString(), used: 12 },
  },
  {
    slug: 'quota-keyword-mining',
    target: 'keyword_mining',
    windowSeconds: 60,
    maxCalls: 5,
    currentWindow: { startedAt: minutesAgo(0.5).toISOString(), used: 1 },
  },
  {
    slug: 'quota-agent-converse',
    target: 'agent.converse',
    windowSeconds: 60,
    maxCalls: 30,
    currentWindow: { startedAt: minutesAgo(0.25).toISOString(), used: 7 },
  },
  {
    slug: 'quota-listing-publish',
    target: 'listing.publish',
    windowSeconds: 86400,
    maxCalls: 10,
    currentWindow: { startedAt: hoursAgo(6).toISOString(), used: 3 },
  },
  {
    slug: 'quota-review-mining',
    target: 'review_mining',
    windowSeconds: 3600,
    maxCalls: 20,
    currentWindow: { startedAt: hoursAgo(0.75).toISOString(), used: 8 },
  },
];

// Quota violations — last 24h. We mix several targets so the demo dashboard
// has interesting bars to render.
const QUOTA_VIOLATION_TARGETS: readonly string[] = [
  'image_gen',
  'keyword_mining',
  'agent.converse',
  'image_gen',
  'review_mining',
  'agent.converse',
  'keyword_mining',
  'listing.publish',
  'image_gen',
  'agent.converse',
  'review_mining',
  'keyword_mining',
];

// Audit log seeds — eight action codes, repeated with varying status to fill
// out the timeline. createdAt is calculated relative to now.
interface AuditSpec {
  slug: string;
  action: string;
  resource: string | null;
  resourceId: string | null;
  status: number;
  metadata: Prisma.JsonValue;
  hoursAgo: number;
}

const AUDIT_LOGS: readonly AuditSpec[] = [
  {
    slug: 'audit-login-1',
    action: 'user.login',
    resource: 'user',
    resourceId: 'self',
    status: 200,
    metadata: { method: 'password', mfa: 'totp', ipCountry: 'US' },
    hoursAgo: 0.5,
  },
  {
    slug: 'audit-login-2',
    action: 'user.login',
    resource: 'user',
    resourceId: 'self',
    status: 401,
    metadata: { method: 'password', failureReason: 'invalid_password' },
    hoursAgo: 6,
  },
  {
    slug: 'audit-token-create-1',
    action: 'token.create',
    resource: 'pat',
    resourceId: 'pat_demo_01',
    status: 201,
    metadata: { scopes: ['read:listings', 'write:agents'], expiresInDays: 90 },
    hoursAgo: 12,
  },
  {
    slug: 'audit-token-create-2',
    action: 'token.create',
    resource: 'pat',
    resourceId: 'pat_demo_02',
    status: 201,
    metadata: { scopes: ['read:listings'], expiresInDays: 30 },
    hoursAgo: 48,
  },
  {
    slug: 'audit-webhook-delete-1',
    action: 'webhook.delete',
    resource: 'webhook',
    resourceId: 'wh_8f3a1c',
    status: 204,
    metadata: { url: 'https://hooks.zapier.com/hooks/...', reason: 'tenant_cleanup' },
    hoursAgo: 18,
  },
  {
    slug: 'audit-workflow-publish-1',
    action: 'workflow.publish',
    resource: 'workflow',
    resourceId: 'wf_listing_qa',
    status: 200,
    metadata: { version: 4, nodeCount: 11, triggerType: 'cron' },
    hoursAgo: 5,
  },
  {
    slug: 'audit-workflow-publish-2',
    action: 'workflow.publish',
    resource: 'workflow',
    resourceId: 'wf_review_mining',
    status: 200,
    metadata: { version: 2, nodeCount: 7, triggerType: 'manual' },
    hoursAgo: 30,
  },
  {
    slug: 'audit-budget-update-1',
    action: 'budget.update',
    resource: 'tenant_budget',
    resourceId: 'budget-monthly-default',
    status: 200,
    metadata: { fromUsd: 30, toUsd: 50, changedField: 'monthlyLimitUsd' },
    hoursAgo: 72,
  },
  {
    slug: 'audit-budget-update-2',
    action: 'budget.update',
    resource: 'tenant_budget',
    resourceId: 'budget-monthly-default',
    status: 200,
    metadata: { fromThresholds: [80, 100], toThresholds: [50, 80, 100] },
    hoursAgo: 120,
  },
  {
    slug: 'audit-approval-approve-1',
    action: 'approval.approve',
    resource: 'approval_request',
    resourceId: 'req-publish-knife-block-002',
    status: 200,
    metadata: { target: 'publish_listing', reviewerNote: 'pricing OK' },
    hoursAgo: 48,
  },
  {
    slug: 'audit-approval-approve-2',
    action: 'approval.approve',
    resource: 'approval_request',
    resourceId: 'req-spend-ads-005',
    status: 200,
    metadata: { target: 'spend_over_usd', amountUsd: 1350 },
    hoursAgo: 120,
  },
  {
    slug: 'audit-approval-deny-1',
    action: 'approval.deny',
    resource: 'approval_request',
    resourceId: 'req-send-email-blast-004',
    status: 200,
    metadata: { target: 'send_email', recipientCount: 38400, reason: 'MAP_violation' },
    hoursAgo: 24,
  },
  {
    slug: 'audit-policy-update-1',
    action: 'policy.update',
    resource: 'approval_policy',
    resourceId: 'policy-spend-over-usd',
    status: 200,
    metadata: { fromAmount: 25, toAmount: 10 },
    hoursAgo: 96,
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Per-model seeders. Each wraps its block in try/catch and logs progress —
// a missing optional field or a schema drift on a single model should not
// take down the rest of the seed.
// ─────────────────────────────────────────────────────────────────────────────

async function seedApprovalPolicies(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<number> {
  let count = 0;
  for (const spec of APPROVAL_POLICIES) {
    try {
      // ApprovalPolicy has a natural composite unique key: [tenantId, target].
      // We use upsert on that so re-runs are idempotent without needing the
      // synthetic uuid as the where-key.
      await prisma.approvalPolicy.upsert({
        where: { tenantId_target: { tenantId: ctx.tenantId, target: spec.target } },
        create: {
          id: stableUuid(ctx.tenantId, spec.slug),
          tenantId: ctx.tenantId,
          target: spec.target,
          threshold: spec.threshold ?? Prisma.JsonNull,
          requireApproval: true,
          enabled: spec.enabled,
        },
        update: {
          threshold: spec.threshold ?? Prisma.JsonNull,
          requireApproval: true,
          enabled: spec.enabled,
        },
      });
      count += 1;
      console.log(`  [governance] policy ok: ${spec.target} (${spec.description})`);
    } catch (err) {
      console.warn(`  [governance] policy SKIP ${spec.target}: ${(err as Error).message}`);
    }
  }
  return count;
}

async function seedApprovalRequests(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<number> {
  let count = 0;
  for (const spec of APPROVAL_REQUESTS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      const requestedAt = daysAgo(spec.ageDays);
      const reviewedAt =
        spec.status === 'approved' || spec.status === 'denied' || spec.status === 'expired'
          ? daysAgo(Math.max(spec.ageDays - 0.5, 0))
          : null;
      const reviewedById =
        spec.status === 'approved' || spec.status === 'denied' ? ctx.userId : null;
      const expiresAt = daysFromNow(spec.expiresInDays);

      await prisma.approvalRequest.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          target: spec.target,
          payloadJson: spec.payload as any,
          requestedById: ctx.userId,
          requestedAt,
          status: spec.status,
          reviewedById,
          reviewedAt,
          reason: spec.reason ?? null,
          expiresAt,
        },
        update: {
          payloadJson: spec.payload as any,
          status: spec.status,
          reviewedById,
          reviewedAt,
          reason: spec.reason ?? null,
          expiresAt,
        },
      });
      count += 1;
      console.log(
        `  [governance] req ok: ${spec.target}/${spec.status} (${spec.slug.slice(4, 24)})`,
      );
    } catch (err) {
      console.warn(`  [governance] req SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }
  return count;
}

async function seedTenantBudgets(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<{ count: number; idBySlug: Map<string, string> }> {
  const idBySlug = new Map<string, string>();
  let count = 0;
  for (const spec of TENANT_BUDGETS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      await prisma.tenantBudget.upsert({
        where: { tenantId_periodKind: { tenantId: ctx.tenantId, periodKind: spec.periodKind } },
        create: {
          id,
          tenantId: ctx.tenantId,
          periodKind: spec.periodKind,
          monthlyLimitUsd: spec.monthlyLimitUsd,
          alertThresholds: spec.alertThresholds as Prisma.JsonArray,
          notifyEmails: spec.notifyEmails as Prisma.JsonArray,
          enabled: true,
        },
        update: {
          monthlyLimitUsd: spec.monthlyLimitUsd,
          alertThresholds: spec.alertThresholds as Prisma.JsonArray,
          notifyEmails: spec.notifyEmails as Prisma.JsonArray,
          enabled: true,
        },
      });
      // Look up the canonical id (the upsert may have used our synthetic id or
      // a pre-existing one); we read it back so alerts FK correctly.
      const row = await prisma.tenantBudget.findUnique({
        where: { tenantId_periodKind: { tenantId: ctx.tenantId, periodKind: spec.periodKind } },
        select: { id: true },
      });
      if (row) idBySlug.set(spec.slug, row.id);
      count += 1;
      console.log(
        `  [governance] budget ok: ${spec.periodKind} cap $${spec.monthlyLimitUsd} thresholds=${JSON.stringify(spec.alertThresholds)}`,
      );
    } catch (err) {
      console.warn(`  [governance] budget SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }
  return { count, idBySlug };
}

async function seedBudgetAlerts(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
  budgetIdBySlug: Map<string, string>,
): Promise<number> {
  let count = 0;
  for (const spec of BUDGET_ALERTS) {
    try {
      const budgetId = budgetIdBySlug.get(spec.budgetSlug);
      if (!budgetId) {
        console.warn(
          `  [governance] alert SKIP ${spec.slug}: parent budget ${spec.budgetSlug} not seeded`,
        );
        continue;
      }
      const id = stableUuid(ctx.tenantId, spec.slug);
      await prisma.budgetAlertFired.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          budgetId,
          level: spec.level,
          period: spec.period,
          firedAt: daysAgo(spec.ageDays),
        },
        update: {
          budgetId,
          level: spec.level,
          period: spec.period,
          firedAt: daysAgo(spec.ageDays),
        },
      });
      count += 1;
      console.log(
        `  [governance] alert ok: ${spec.period} level=${spec.level}% (${spec.ageDays}d ago)`,
      );
    } catch (err) {
      console.warn(`  [governance] alert SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }
  return count;
}

async function seedToolQuotaPolicies(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<number> {
  let count = 0;
  for (const spec of QUOTA_POLICIES) {
    try {
      await prisma.toolQuotaPolicy.upsert({
        where: { tenantId_target: { tenantId: ctx.tenantId, target: spec.target } },
        create: {
          id: stableUuid(ctx.tenantId, spec.slug),
          tenantId: ctx.tenantId,
          target: spec.target,
          windowSeconds: spec.windowSeconds,
          maxCalls: spec.maxCalls,
          currentWindow: spec.currentWindow as any,
        },
        update: {
          windowSeconds: spec.windowSeconds,
          maxCalls: spec.maxCalls,
          currentWindow: spec.currentWindow as any,
        },
      });
      count += 1;
      console.log(
        `  [governance] quota ok: ${spec.target} ${spec.maxCalls}/${spec.windowSeconds}s`,
      );
    } catch (err) {
      console.warn(`  [governance] quota SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }
  return count;
}

async function seedQuotaViolations(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<number> {
  let count = 0;
  // Distribute violations across the last 24h. We bucket by hour so the demo
  // chart renders a smooth distribution rather than a single spike.
  for (let i = 0; i < QUOTA_VIOLATION_TARGETS.length; i++) {
    const target = QUOTA_VIOLATION_TARGETS[i];
    const slug = `violation-${i.toString().padStart(2, '0')}-${target}`;
    try {
      const id = stableUuid(ctx.tenantId, slug);
      const hourOffset = (i * 24) / QUOTA_VIOLATION_TARGETS.length; // 0..24
      const attemptCount = ((i * 7) % 5) + 1; // deterministic 1..5
      await prisma.quotaViolation.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          target,
          deniedAt: hoursAgo(hourOffset),
          attemptCount,
        },
        update: {
          target,
          deniedAt: hoursAgo(hourOffset),
          attemptCount,
        },
      });
      count += 1;
    } catch (err) {
      console.warn(`  [governance] violation SKIP ${slug}: ${(err as Error).message}`);
    }
  }
  console.log(`  [governance] violations ok: ${count} rows across last 24h`);
  return count;
}

async function seedAuditLogs(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<number> {
  let count = 0;
  const ipPool = ['203.0.113.42', '198.51.100.7', '192.0.2.18', '203.0.113.99'];
  const uaPool = [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0',
    'Neptune-CLI/1.4.2 (linux; x86_64)',
    'Neptune-Mobile/2.0.1 (iOS 17.5; iPhone15,3)',
  ];

  for (let i = 0; i < AUDIT_LOGS.length; i++) {
    const spec = AUDIT_LOGS[i];
    try {
      // AuditLog has a BigInt autoincrement primary key, so we can't upsert
      // by a synthetic UUID. Instead we look for an existing row with the
      // same (tenantId, action, resourceId, createdAt-ish) signature and
      // create if absent. For idempotency we use a deterministic createdAt
      // and check that exact combination.
      const createdAt = hoursAgo(spec.hoursAgo);
      const existing = await prisma.auditLog.findFirst({
        where: {
          tenantId: ctx.tenantId,
          action: spec.action,
          resourceId: spec.resourceId,
          createdAt,
        },
        select: { id: true },
      });
      if (existing) {
        // Already seeded — skip silently to keep the run idempotent.
        count += 1;
        continue;
      }

      await prisma.auditLog.create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action: spec.action,
          resource: spec.resource,
          resourceId: spec.resourceId,
          status: spec.status,
          ip: pick(ipPool, i),
          userAgent: pick(uaPool, i),
          traceId: `trace-${stableUuid(ctx.tenantId, spec.slug).slice(0, 16)}`,
          metadata: spec.metadata as any,
          createdAt,
        },
      });
      count += 1;
    } catch (err) {
      console.warn(`  [governance] audit SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }
  console.log(`  [governance] audit ok: ${count} rows`);
  return count;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public entrypoint — orchestrates all six model seeders in dependency order:
//   1. ApprovalPolicy   (independent)
//   2. ApprovalRequest  (independent of policies; foreign-key-free)
//   3. TenantBudget     (independent)
//   4. BudgetAlertFired (FK -> TenantBudget.id)
//   5. ToolQuotaPolicy  (independent)
//   6. QuotaViolation   (independent — no FK to policy, joined by tenant+target)
//   7. AuditLog         (independent)
// ─────────────────────────────────────────────────────────────────────────────
export async function seedGovernance(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<void> {
  console.log(`[governance] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`);

  let policies = 0;
  let requests = 0;
  let budgets = 0;
  let budgetIds: Map<string, string> = new Map();
  let alerts = 0;
  let quotas = 0;
  let violations = 0;
  let audits = 0;

  try {
    policies = await seedApprovalPolicies(prisma, ctx);
  } catch (err) {
    console.warn(`[governance] approvalPolicies failed: ${(err as Error).message}`);
  }

  try {
    requests = await seedApprovalRequests(prisma, ctx);
  } catch (err) {
    console.warn(`[governance] approvalRequests failed: ${(err as Error).message}`);
  }

  try {
    const r = await seedTenantBudgets(prisma, ctx);
    budgets = r.count;
    budgetIds = r.idBySlug;
  } catch (err) {
    console.warn(`[governance] tenantBudgets failed: ${(err as Error).message}`);
  }

  try {
    alerts = await seedBudgetAlerts(prisma, ctx, budgetIds);
  } catch (err) {
    console.warn(`[governance] budgetAlerts failed: ${(err as Error).message}`);
  }

  try {
    quotas = await seedToolQuotaPolicies(prisma, ctx);
  } catch (err) {
    console.warn(`[governance] toolQuotaPolicies failed: ${(err as Error).message}`);
  }

  try {
    violations = await seedQuotaViolations(prisma, ctx);
  } catch (err) {
    console.warn(`[governance] quotaViolations failed: ${(err as Error).message}`);
  }

  try {
    audits = await seedAuditLogs(prisma, ctx);
  } catch (err) {
    console.warn(`[governance] auditLogs failed: ${(err as Error).message}`);
  }

  console.log(
    `[governance] DONE policies=${policies} requests=${requests} budgets=${budgets} alerts=${alerts} quotas=${quotas} violations=${violations} audits=${audits}`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Standalone CLI entry — `tsx apps/api/prisma/seed-demo/governance.ts` runs
// the seeder against the demo tenant referenced via env vars, with sane
// fallbacks for local dev. This block is skipped when imported as a module.
// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  const prisma = new PrismaClient();
  const tenantId = process.env.DEMO_TENANT_ID ?? '00000000-0000-0000-0000-00000000d1d1';
  const userId = process.env.DEMO_USER_ID ?? '00000000-0000-0000-0000-00000000u5e7';
  try {
    await seedGovernance(prisma, { tenantId, userId });
  } finally {
    await prisma.$disconnect();
  }
}

// Detect direct invocation. We compare against require.main for CJS-compat
// and fall back to a process.argv heuristic for tsx/ESM.
const isDirect =
  // CJS: require.main is defined when run directly.
  // We use a typeof guard so this works under both runtime modes.
  (typeof require !== 'undefined' && require.main === module) ||
  (typeof process !== 'undefined' &&
    process.argv[1] !== undefined &&
    process.argv[1].endsWith('governance.ts'));

if (isDirect) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[governance] FATAL', err);
      process.exit(1);
    });
}
