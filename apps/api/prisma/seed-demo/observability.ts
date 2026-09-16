/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — stream E: Observability / Notifications.
//
// Seeds:
//   - Notification rows for the demo admin user (mixed read/unread)
//   - OpportunityScan rows so the opportunity-finder surface has rows
//
// Signature: seedObservability(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';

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
  const a = ns;
  const b = (h1 >>> 16).toString(16).padStart(4, '0');
  const c = (h1 & 0xffff).toString(16).padStart(4, '0');
  const d = (h2 >>> 16).toString(16).padStart(4, '0');
  const e = ((h2 & 0xffff).toString(16).padStart(4, '0') + slug.length.toString(16).padStart(8, '0')).slice(0, 12);
  return `${a}-${b}-${c}-${d}-${e}`;
}

const hoursAgo = (n: number) => new Date(Date.now() - n * 60 * 60 * 1000);
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

interface NotifSpec {
  slug: string;
  kind: 'info' | 'warning' | 'error' | 'success';
  title: string;
  body: string;
  actionUrl?: string;
  read: boolean;
  hoursAgo: number;
}

const NOTIFICATIONS: readonly NotifSpec[] = [
  {
    slug: 'notif-budget-80',
    kind: 'warning',
    title: 'Monthly budget at 80%',
    body: 'You have used $40 of your $50 monthly budget. Consider raising the cap or pausing low-priority agents.',
    actionUrl: '/settings/billing',
    read: false,
    hoursAgo: 4,
  },
  {
    slug: 'notif-approval-pending',
    kind: 'info',
    title: '3 approval requests pending review',
    body: 'Publish listings × 2, send email × 1. Reviewer SLA is 24h.',
    actionUrl: '/governance/approvals',
    read: false,
    hoursAgo: 6,
  },
  {
    slug: 'notif-workflow-failed',
    kind: 'error',
    title: 'Workflow failed: wf_review_mining',
    body: 'Run #482 failed at step 3 (helium10 timeout). Auto-retry scheduled in 15m.',
    actionUrl: '/workflows/wf_review_mining',
    read: false,
    hoursAgo: 8,
  },
  {
    slug: 'notif-listing-published',
    kind: 'success',
    title: 'Listing published: Damascus Knife Block',
    body: 'YOGA-MAT-CORK was approved and published to US marketplace.',
    actionUrl: '/listings',
    read: true,
    hoursAgo: 30,
  },
  {
    slug: 'notif-quota-violation',
    kind: 'warning',
    title: 'Quota exceeded: image_gen',
    body: '52/50 calls in the last hour. Next burst window opens in 22 minutes.',
    actionUrl: '/governance/quotas',
    read: true,
    hoursAgo: 36,
  },
  {
    slug: 'notif-pat-created',
    kind: 'info',
    title: 'New personal access token created',
    body: 'Token "Neptune CLI — Macbook" was created with scopes read:listings, write:agents.',
    actionUrl: '/settings/tokens',
    read: true,
    hoursAgo: 50,
  },
];

interface ScanSpec {
  slug: string;
  seedQuery: string;
  category: string;
  marketplace: string;
  // Mirrors prisma enum OpportunityScanStatus.
  status: 'queued' | 'running' | 'done' | 'failed';
  ageDays: number;
}

const SCANS: readonly ScanSpec[] = [
  {
    slug: 'scan-yoga-mats',
    seedQuery: 'cork yoga mat',
    category: 'Sports & Outdoors',
    marketplace: 'US',
    status: 'done',
    ageDays: 2,
  },
  {
    slug: 'scan-knife-blocks',
    seedQuery: 'damascus knife block',
    category: 'Home & Kitchen',
    marketplace: 'US',
    status: 'done',
    ageDays: 4,
  },
  {
    slug: 'scan-pet-orthopedic-bed',
    seedQuery: 'orthopedic dog bed',
    category: 'Pet Supplies',
    marketplace: 'US',
    status: 'done',
    ageDays: 6,
  },
  {
    slug: 'scan-air-purifier-de',
    seedQuery: 'luftreiniger schlafzimmer',
    category: 'Home',
    marketplace: 'DE',
    status: 'running',
    ageDays: 0,
  },
  {
    slug: 'scan-eco-water-bottle',
    seedQuery: 'reusable insulated water bottle',
    category: 'Sports & Outdoors',
    marketplace: 'US',
    status: 'queued',
    ageDays: 0,
  },
];

export async function seedObservability(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<void> {
  console.log(
    `[observability] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`,
  );

  let notifs = 0;
  let scans = 0;

  // Notifications use BigInt autoincrement — we can't upsert by id. Instead
  // we check (tenantId, userId, title) before inserting.
  for (const spec of NOTIFICATIONS) {
    try {
      const existing = await prisma.notification.findFirst({
        where: { tenantId: ctx.tenantId, userId: ctx.userId, title: spec.title },
        select: { id: true },
      });
      if (existing) {
        notifs += 1;
        continue;
      }
      const createdAt = hoursAgo(spec.hoursAgo);
      await prisma.notification.create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          kind: spec.kind,
          title: spec.title,
          body: spec.body,
          actionUrl: spec.actionUrl,
          read: spec.read,
          readAt: spec.read ? hoursAgo(spec.hoursAgo - 1) : null,
          createdAt,
        },
      });
      notifs += 1;
      console.log(`  [observability] notif ok: ${spec.kind} "${spec.title.slice(0, 40)}"`);
    } catch (err) {
      console.warn(`  [observability] notif SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  for (const spec of SCANS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      const startedAt =
        spec.status === 'running' || spec.status === 'done' ? daysAgo(spec.ageDays) : null;
      const finishedAt = spec.status === 'done' ? daysAgo(Math.max(spec.ageDays - 0.5, 0)) : null;
      await prisma.opportunityScan.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          seedQuery: spec.seedQuery,
          category: spec.category,
          marketplace: spec.marketplace,
          status: spec.status,
          startedAt,
          finishedAt,
          createdAt: daysAgo(spec.ageDays),
        },
        update: { status: spec.status, startedAt, finishedAt },
      });
      scans += 1;
      console.log(`  [observability] scan ok: ${spec.marketplace} "${spec.seedQuery}" (${spec.status})`);
    } catch (err) {
      console.warn(`  [observability] scan SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  console.log(`[observability] DONE notifications=${notifs} scans=${scans}`);
}
