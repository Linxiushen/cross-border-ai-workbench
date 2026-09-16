/* eslint-disable no-console */
// ─────────────────────────────────────────────────────────────────────────────
// Demo seed — stream C: Integrations.
//
// Seeds:
//   - WebhookSubscription
//   - PersonalAccessToken (PAT)
//   - CustomMcpTool
//   - MarketplaceListing (a few "published" entries so the gallery has rows)
//
// Signature: seedIntegrations(prisma, { tenantId, userId })
// ─────────────────────────────────────────────────────────────────────────────

import { PrismaClient } from '@prisma/client';

// Stable id helper — same approach as governance.ts (FNV-1a x2 → UUID).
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

const WEBHOOKS = [
  {
    slug: 'wh-zapier-orders',
    url: 'https://hooks.zapier.com/hooks/catch/8429301/orders/',
    secret: 'whsec_demo_orders_4f3a',
    events: ['order.created', 'order.fulfilled'],
    status: 'active' as const,
  },
  {
    slug: 'wh-make-listings',
    url: 'https://hook.eu1.make.com/abc123listingspublished',
    secret: 'whsec_demo_listings_9c2b',
    events: ['listing.published', 'listing.updated'],
    status: 'active' as const,
  },
  {
    slug: 'wh-slack-alerts',
    url: 'https://hooks.slack.com/services/T000/B000/demoSlackAlerts',
    secret: 'whsec_demo_slack_a1e9',
    events: ['alert.fired', 'budget.exceeded'],
    status: 'active' as const,
  },
  {
    slug: 'wh-paused-internal',
    url: 'https://internal.neptune-demo.com/webhook/audit',
    secret: 'whsec_demo_internal_7d',
    events: ['audit.log'],
    status: 'paused' as const,
  },
];

const PATS = [
  { slug: 'pat-cli-mac', name: 'Neptune CLI — Macbook', scopes: ['read:listings', 'write:agents'], expiresInDays: 90 },
  { slug: 'pat-ci-deploy', name: 'CI deploy bot', scopes: ['read:listings', 'write:listings'], expiresInDays: 365 },
  { slug: 'pat-readonly-dashboard', name: 'Read-only dashboard', scopes: ['read:listings', 'read:analytics'], expiresInDays: 30 },
];

const CUSTOM_MCP_TOOLS = [
  {
    slug: 'mcp-shopify-orders',
    name: 'shopify-orders',
    description: 'Fetch Shopify orders by date range',
    endpoint: 'https://api.example.com/mcp/shopify-orders',
    inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } },
  },
  {
    slug: 'mcp-helium10-keywords',
    name: 'helium10-keywords',
    description: 'Query Helium10 for keyword opportunities',
    endpoint: 'https://api.example.com/mcp/h10-keywords',
    inputSchema: { type: 'object', properties: { seed: { type: 'string' }, marketplace: { type: 'string' } } },
  },
  {
    slug: 'mcp-erp-inventory',
    name: 'erp-inventory',
    description: 'Internal ERP inventory lookup',
    endpoint: 'https://internal.neptune-demo.com/mcp/inventory',
    inputSchema: { type: 'object', properties: { sku: { type: 'string' } } },
  },
];

const MARKETPLACE_LISTINGS = [
  {
    slug: 'mk-workflow-listing-qa',
    listingType: 'workflow',
    name: 'Listing QA Automation',
    description: 'Auto-check new listings against title/bullet/image rules, flag issues to Slack.',
    tags: ['listings', 'qa', 'amazon'],
    authorName: 'Neptune Demo Team',
  },
  {
    slug: 'mk-prompt-review-themes',
    listingType: 'prompt',
    name: 'Review Theme Extractor',
    description: 'Cluster review feedback into actionable product-improvement themes.',
    tags: ['reviews', 'analytics'],
    authorName: 'Neptune Demo Team',
  },
  {
    slug: 'mk-mcp-shopify-bridge',
    listingType: 'custom_mcp',
    name: 'Shopify Bridge',
    description: 'Expose Shopify order/inventory data as MCP tools for any agent.',
    tags: ['shopify', 'mcp', 'orders'],
    authorName: 'Community',
  },
  {
    slug: 'mk-workflow-ppc-negatives',
    listingType: 'workflow',
    name: 'PPC Negative Keyword Sweeper',
    description: 'Weekly pass over search-term reports, propose negatives, queue for approval.',
    tags: ['ppc', 'ads', 'amazon'],
    authorName: 'Neptune Demo Team',
  },
];

export async function seedIntegrations(
  prisma: PrismaClient,
  ctx: { tenantId: string; userId: string },
): Promise<void> {
  console.log(
    `[integrations] seeding for tenant=${ctx.tenantId.slice(0, 8)} user=${ctx.userId.slice(0, 8)}`,
  );

  let webhooks = 0;
  let pats = 0;
  let mcps = 0;
  let listings = 0;

  for (const spec of WEBHOOKS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      await prisma.webhookSubscription.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          url: spec.url,
          secret: spec.secret,
          events: spec.events,
          status: spec.status,
        },
        update: { url: spec.url, events: spec.events, status: spec.status },
      });
      webhooks += 1;
      console.log(`  [integrations] webhook ok: ${spec.url.slice(0, 50)}`);
    } catch (err) {
      console.warn(`  [integrations] webhook SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  for (const spec of PATS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      const prefix = `npat_${spec.slug.slice(4, 12)}`;
      const hashedToken = `demo_hash_${id.replace(/-/g, '').slice(0, 32)}`;
      const expiresAt = new Date(Date.now() + spec.expiresInDays * 24 * 60 * 60 * 1000);
      await prisma.personalAccessToken.upsert({
        where: { id },
        create: {
          id,
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          name: spec.name,
          hashedToken,
          prefix,
          scopes: spec.scopes,
          expiresAt,
        },
        update: { name: spec.name, scopes: spec.scopes, expiresAt },
      });
      pats += 1;
      console.log(`  [integrations] pat ok: ${spec.name}`);
    } catch (err) {
      console.warn(`  [integrations] pat SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  for (const spec of CUSTOM_MCP_TOOLS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      await prisma.customMcpTool.upsert({
        where: { tenantId_name: { tenantId: ctx.tenantId, name: spec.name } },
        create: {
          id,
          tenantId: ctx.tenantId,
          name: spec.name,
          description: spec.description,
          endpoint: spec.endpoint,
          inputSchema: spec.inputSchema,
          createdBy: ctx.userId,
        },
        update: {
          description: spec.description,
          endpoint: spec.endpoint,
          inputSchema: spec.inputSchema,
        },
      });
      mcps += 1;
      console.log(`  [integrations] mcp ok: ${spec.name}`);
    } catch (err) {
      console.warn(`  [integrations] mcp SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  for (const spec of MARKETPLACE_LISTINGS) {
    try {
      const id = stableUuid(ctx.tenantId, spec.slug);
      await prisma.marketplaceListing.upsert({
        where: { id },
        create: {
          id,
          listingType: spec.listingType,
          srcTenantId: ctx.tenantId,
          srcResourceId: spec.slug,
          name: spec.name,
          description: spec.description,
          tags: spec.tags,
          authorName: spec.authorName,
          status: 'published',
          publishedAt: new Date(),
        },
        update: {
          name: spec.name,
          description: spec.description,
          tags: spec.tags,
          status: 'published',
        },
      });
      listings += 1;
      console.log(`  [integrations] listing ok: ${spec.name} (${spec.listingType})`);
    } catch (err) {
      console.warn(`  [integrations] listing SKIP ${spec.slug}: ${(err as Error).message}`);
    }
  }

  console.log(
    `[integrations] DONE webhooks=${webhooks} pats=${pats} mcps=${mcps} listings=${listings}`,
  );
}
