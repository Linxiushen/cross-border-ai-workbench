import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma.service';

/**
 * MarketplaceService —— gallery for shareable workflows / prompts / custom MCP tools.
 *
 * Why we copy at install time (instead of referencing the source):
 *   - The publisher might delete or mutate the source resource later. An install
 *     is a SNAPSHOT — the installing tenant owns their copy and can fork it.
 *   - This also keeps the source/install resources in their respective tenants'
 *     own row-level scope, so existing list/get/edit queries (which all filter
 *     `where tenantId = ...`) Just Work for the installed copy without special
 *     casing "is this row a marketplace dupe?".
 *
 * Visibility:
 *   - status='published' rows are visible to ANY logged-in tenant via /marketplace.
 *   - status='draft' / 'archived' are only visible to the source tenant.
 *
 * Authorization:
 *   - publish: only by the owner of the source resource (tenantId match on source).
 *   - unpublish: only by the source tenant (srcTenantId match) — we keep ownership
 *     tied to the listing's source tenant, not "whoever's logged in".
 *   - install: any logged-in tenant. We just guard against double-installs via
 *     the unique (listingId, tenantId) index.
 *
 * Counter integrity:
 *   - `installs` is incremented inside the same transaction that creates the
 *     MarketplaceInstall row, so it never drifts from COUNT(installs).
 */
@Injectable()
export class MarketplaceService {
  private readonly logger = new Logger(MarketplaceService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ─────────────────────────── List / Search ─────────────────────────

  /**
   * Public-ish listing: returns `published` rows from ANY tenant.
   * Filters: type, single tag, fuzzy text query against name + description.
   * Ordered by installs desc (popularity) then publishedAt desc (recency tiebreak).
   */
  async list(filters: {
    type?: 'workflow' | 'prompt' | 'custom_mcp';
    tag?: string;
    q?: string;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
    const where: Prisma.MarketplaceListingWhereInput = { status: 'published' };
    if (filters.type) where.listingType = filters.type;
    if (filters.q && filters.q.trim()) {
      const q = filters.q.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
    }
    // Prisma can't index-scan Json `array_contains` on Postgres in all cases,
    // so we fall back to a raw json filter. The `@@index([listingType, status,
    // installs])` still narrows the scan window cheaply.
    if (filters.tag && filters.tag.trim()) {
      where.tags = { array_contains: [filters.tag.trim()] } as any;
    }
    const items = await this.prisma.marketplaceListing.findMany({
      where,
      orderBy: [{ installs: 'desc' }, { publishedAt: 'desc' }],
      take: limit,
    });
    return items.map(toPublic);
  }

  /**
   * Single listing detail — must be published, OR the caller must be from the
   * source tenant (so authors can preview their own draft).
   */
  async get(id: string, callerTenantId: string) {
    const row = await this.prisma.marketplaceListing.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('listing not found');
    if (row.status !== 'published' && row.srcTenantId !== callerTenantId) {
      throw new NotFoundException('listing not found');
    }
    const installedHere = await this.prisma.marketplaceInstall.findUnique({
      where: { listingId_tenantId: { listingId: id, tenantId: callerTenantId } },
    });
    return {
      ...toPublic(row),
      installedByCaller: !!installedHere,
      isOwnedByCaller: row.srcTenantId === callerTenantId,
    };
  }

  // ─────────────────────────── Publish ───────────────────────────────

  /**
   * Snapshot a local resource into a MarketplaceListing.
   *
   * We don't *move* anything — the source row stays put in the publisher's
   * tenant. The listing carries a copy of the relevant fields (name, desc,
   * tags) plus a pointer back to the source so we can re-snapshot if needed.
   *
   * Idempotency: we DO allow republishing the same source — that creates a
   * fresh draft listing. (Most app designs want versioning here; we lean
   * minimalist and let the publisher archive old listings themselves.)
   */
  async publish(input: {
    srcTenantId: string;
    actorUserId: string;
    listingType: 'workflow' | 'prompt' | 'custom_mcp';
    srcResourceId: string;
    nameOverride?: string;
    descriptionOverride?: string;
    tags?: string[];
    icon?: string;
    authorName?: string;
  }) {
    const snapshot = await this.resolveSourceSnapshot(
      input.srcTenantId,
      input.listingType,
      input.srcResourceId,
    );
    const name = (input.nameOverride ?? snapshot.name).trim();
    if (!name || name.length > 120) {
      throw new BadRequestException('name must be 1..120 chars');
    }
    const description = (input.descriptionOverride ?? snapshot.description ?? '').trim();
    if (description.length > 1000) {
      throw new BadRequestException('description must be ≤ 1000 chars');
    }
    const tags = sanitizeTags(input.tags);
    const listing = await this.prisma.marketplaceListing.create({
      data: {
        listingType: input.listingType,
        srcTenantId: input.srcTenantId,
        srcResourceId: input.srcResourceId,
        name,
        description,
        tags: tags as any,
        icon: input.icon ?? null,
        authorName: input.authorName ?? null,
        status: 'published',
        publishedAt: new Date(),
      },
    });
    this.logger.log(
      `marketplace publish tenant=${input.srcTenantId} type=${input.listingType} src=${input.srcResourceId} listing=${listing.id}`,
    );
    return toPublic(listing);
  }

  async unpublish(listingId: string, callerTenantId: string) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
    });
    if (!listing) throw new NotFoundException('listing not found');
    if (listing.srcTenantId !== callerTenantId) {
      throw new ForbiddenException('only the publishing tenant can unpublish');
    }
    if (listing.status === 'archived') {
      return toPublic(listing); // already done; idempotent
    }
    const updated = await this.prisma.marketplaceListing.update({
      where: { id: listingId },
      data: { status: 'archived' },
    });
    this.logger.log(`marketplace unpublish tenant=${callerTenantId} listing=${listingId}`);
    return toPublic(updated);
  }

  // ─────────────────────────── Install ───────────────────────────────

  /**
   * Copy a published listing's source resource into the installer's tenant.
   *
   * Sequence:
   *   1. Re-read the listing (must be published).
   *   2. Re-read the source resource (it might have been mutated since publish
   *      — that's fine, the install reflects "what the publisher has now").
   *   3. In one transaction: clone the resource for the installer tenant +
   *      write MarketplaceInstall + bump listing.installs.
   *
   * Anti-double-install: the @@unique([listingId, tenantId]) handles this. We
   * catch P2002 to throw a friendlier 409.
   */
  async install(listingId: string, installerTenantId: string, installedById: string) {
    const listing = await this.prisma.marketplaceListing.findUnique({
      where: { id: listingId },
    });
    if (!listing || listing.status !== 'published') {
      throw new NotFoundException('listing not found');
    }
    if (listing.srcTenantId === installerTenantId) {
      throw new BadRequestException("can't install your own listing");
    }
    const snapshot = await this.resolveSourceSnapshot(
      listing.srcTenantId,
      listing.listingType as any,
      listing.srcResourceId,
    );
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const newResourceId = await this.cloneIntoTenant(
          tx,
          listing.listingType as any,
          snapshot,
          installerTenantId,
          installedById,
          listing.name,
        );
        await tx.marketplaceInstall.create({
          data: {
            listingId: listing.id,
            tenantId: installerTenantId,
            installedById,
          },
        });
        await tx.marketplaceListing.update({
          where: { id: listing.id },
          data: { installs: { increment: 1 } },
        });
        return newResourceId;
      });
      this.logger.log(
        `marketplace install tenant=${installerTenantId} listing=${listingId} resource=${result}`,
      );
      return { installedResourceId: result, listingId };
    } catch (e: any) {
      if (e?.code === 'P2002') {
        throw new ConflictException('already installed in this tenant');
      }
      throw e;
    }
  }

  // ─────────────────────────── Source resolution ─────────────────────

  /**
   * Pull the publisher's row out of the right table and return a normalized
   * snapshot. We throw a generic 404 if it's missing — the listing might be
   * orphaned (publisher deleted the underlying resource) and we don't want
   * to leak that to other tenants.
   */
  private async resolveSourceSnapshot(
    srcTenantId: string,
    type: 'workflow' | 'prompt' | 'custom_mcp',
    srcResourceId: string,
  ): Promise<SourceSnapshot> {
    if (type === 'workflow') {
      const w = await this.prisma.workflowTemplate.findUnique({
        where: { id: srcResourceId },
      });
      if (!w || w.tenantId !== srcTenantId) {
        throw new NotFoundException('source workflow missing');
      }
      return {
        kind: 'workflow',
        name: w.name,
        description: w.description ?? '',
        payload: { graph: w.graph },
      };
    }
    if (type === 'prompt') {
      const p = await this.prisma.promptLibraryEntry.findUnique({
        where: { id: srcResourceId },
        include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
      });
      if (!p || p.tenantId !== srcTenantId) {
        throw new NotFoundException('source prompt missing');
      }
      const head = p.versions[0];
      return {
        kind: 'prompt',
        name: p.name,
        description: p.description ?? '',
        payload: {
          category: p.category,
          content: head?.content ?? '',
          metadata: head?.metadata ?? null,
        },
      };
    }
    if (type === 'custom_mcp') {
      const t = await this.prisma.customMcpTool.findUnique({
        where: { id: srcResourceId },
      });
      if (!t || t.tenantId !== srcTenantId) {
        throw new NotFoundException('source custom MCP tool missing');
      }
      return {
        kind: 'custom_mcp',
        name: t.name,
        description: t.description,
        payload: {
          endpoint: t.endpoint,
          method: t.method,
          inputSchema: t.inputSchema,
          outputSchema: t.outputSchema,
          // Intentionally NOT including authHeader — secrets never get shared.
        },
      };
    }
    throw new BadRequestException(`unsupported listing type: ${type as string}`);
  }

  /**
   * Materialize the snapshot in the installer's tenant. Returns the newly
   * created resource id, which the API returns to the UI for a "open it now"
   * link.
   *
   * Naming collision strategy: if the installer already has a resource with
   * the same name, we suffix with " (installed)" / " (installed 2)" etc.
   * This is gentler than 409'ing on a non-fatal name clash.
   */
  private async cloneIntoTenant(
    tx: Prisma.TransactionClient,
    type: 'workflow' | 'prompt' | 'custom_mcp',
    snap: SourceSnapshot,
    tenantId: string,
    userId: string,
    listingName: string,
  ): Promise<string> {
    if (type === 'workflow') {
      const name = await uniquifyName(
        listingName,
        (candidate) =>
          tx.workflowTemplate.count({ where: { tenantId, name: candidate } }).then((n) => n > 0),
      );
      const row = await tx.workflowTemplate.create({
        data: {
          tenantId,
          userId,
          name,
          description: snap.description,
          graph: (snap.payload as any).graph,
        },
      });
      return row.id;
    }
    if (type === 'prompt') {
      const name = await uniquifyName(
        listingName,
        (candidate) =>
          tx.promptLibraryEntry
            .count({ where: { tenantId, name: candidate } })
            .then((n) => n > 0),
      );
      const entry = await tx.promptLibraryEntry.create({
        data: {
          tenantId,
          name,
          category: (snap.payload as any).category ?? 'imported',
          description: snap.description,
        },
      });
      const version = await tx.promptLibraryVersion.create({
        data: {
          promptId: entry.id,
          version: 1,
          content: (snap.payload as any).content ?? '',
          metadata: (snap.payload as any).metadata,
          createdBy: userId,
        },
      });
      await tx.promptLibraryEntry.update({
        where: { id: entry.id },
        data: { activeVersionId: version.id },
      });
      return entry.id;
    }
    if (type === 'custom_mcp') {
      const safeName = sanitizeMcpName(listingName);
      const name = await uniquifyMcpName(
        safeName,
        (candidate) =>
          tx.customMcpTool
            .count({ where: { tenantId, name: candidate } })
            .then((n) => n > 0),
      );
      const row = await tx.customMcpTool.create({
        data: {
          tenantId,
          name,
          description: snap.description || '(imported from marketplace)',
          endpoint: (snap.payload as any).endpoint,
          method: (snap.payload as any).method ?? 'POST',
          authHeader: null, // never carried across tenants
          inputSchema: (snap.payload as any).inputSchema,
          outputSchema: (snap.payload as any).outputSchema ?? null,
          enabled: true,
          createdBy: userId,
        },
      });
      return row.id;
    }
    throw new BadRequestException('unsupported clone type');
  }
}

// ─────────────────────────── helpers ───────────────────────────

interface SourceSnapshot {
  kind: 'workflow' | 'prompt' | 'custom_mcp';
  name: string;
  description: string;
  payload: Record<string, unknown>;
}

function toPublic(row: {
  id: string;
  listingType: string;
  srcTenantId: string;
  srcResourceId: string;
  name: string;
  description: string;
  tags: unknown;
  icon: string | null;
  authorName: string | null;
  status: string;
  installs: number;
  createdAt: Date;
  publishedAt: Date | null;
}) {
  return {
    id: row.id,
    listingType: row.listingType,
    srcTenantId: row.srcTenantId,
    srcResourceId: row.srcResourceId,
    name: row.name,
    description: row.description,
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    icon: row.icon,
    authorName: row.authorName,
    status: row.status,
    installs: row.installs,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
  };
}

/**
 * Pull tags down to: trimmed, lowercased (since marketplace search is case
 * insensitive), <=24 chars each, max 8. Throws nothing — silently drops bad
 * entries so the UI doesn't have to validate.
 */
function sanitizeTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (typeof r !== 'string') continue;
    const t = r.trim().toLowerCase().slice(0, 24);
    if (!t) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * Suffix " (installed)" / " (installed 2)" until the name is unique within the
 * target tenant. Caps at 99 attempts as a sanity check.
 */
async function uniquifyName(
  base: string,
  exists: (candidate: string) => Promise<boolean>,
): Promise<string> {
  const trimmed = base.slice(0, 100);
  if (!(await exists(trimmed))) return trimmed;
  for (let i = 1; i < 100; i++) {
    const candidate =
      i === 1 ? `${trimmed} (installed)` : `${trimmed} (installed ${i})`;
    if (!(await exists(candidate))) return candidate;
  }
  // Astronomical fallback — uuid prefix.
  return `${trimmed}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Custom-MCP names have a regex constraint (^[a-z][a-z0-9_-]{2,63}$), so naïve
 * suffixing won't fly. We normalize the listing name first then dedupe with a
 * trailing -N counter.
 */
function sanitizeMcpName(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  if (slug && /^[a-z]/.test(slug) && slug.length >= 3) return slug;
  return `imported-${Math.random().toString(36).slice(2, 8)}`;
}

async function uniquifyMcpName(
  base: string,
  exists: (candidate: string) => Promise<boolean>,
): Promise<string> {
  if (!(await exists(base))) return base;
  for (let i = 1; i < 100; i++) {
    const candidate = `${base}-${i}`.slice(0, 64);
    if (!(await exists(candidate))) return candidate;
  }
  return `${base}-${Math.random().toString(36).slice(2, 6)}`;
}
