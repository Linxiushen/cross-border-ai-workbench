import { Injectable, Logger } from '@nestjs/common';
import { Readable } from 'stream';
import { PrismaService } from '../../common/prisma.service';

export interface ExplorerFilters {
  actor?: string;       // userId OR email-resolved (caller pre-resolves email→userId)
  actorEmail?: string;  // optional join filter
  action?: string;
  resource?: string;
  resourceId?: string;
  status?: number;
  since?: Date;
  until?: Date;
  limit?: number;
  cursor?: bigint;
  tenantId?: string;
}

export interface ExplorerRow {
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
  createdAt: Date;
}

/**
 * AuditExplorerService — admin-only aggregator over the existing AuditLog table.
 *
 * Why a separate service from AuditService:
 *   - AuditService is a write-side singleton with a narrow `list(tenantId)` read.
 *   - Explorer reads ACROSS tenants (admin), filters by actor/resource/date,
 *     resolves user→email for display, and exports CSV. Mixing those concerns
 *     into AuditService would force the write-hot-path service to grow joins.
 *
 * Safety:
 *   - All entrypoints are AdminGuard-gated in the controller.
 *   - CSV stream caps at MAX_EXPORT_ROWS to avoid pathological export jobs.
 */
@Injectable()
export class AuditExplorerService {
  private readonly logger = new Logger(AuditExplorerService.name);

  static readonly DEFAULT_LIMIT = 50;
  static readonly MAX_LIMIT = 200;
  private static readonly MAX_EXPORT_ROWS = 50_000;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Paginated list across all tenants (admin view).
   * Cursor is the AuditLog.id (BigInt) — strictly descending.
   */
  async list(filters: ExplorerFilters): Promise<{ items: ExplorerRow[]; nextCursor: string | null }> {
    const limit = clampLimit(filters.limit);
    const where = {
      ...this.buildWhere(filters),
      ...(filters.cursor ? { id: { lt: filters.cursor } } : {}),
    };

    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: limit + 1, // peek one extra for nextCursor
    });

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;

    // Resolve userIds → emails in one batch (avoids N+1)
    const userIds = uniq(sliced.map((r) => r.userId).filter((u): u is string => !!u));
    const emails = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true },
        })
      : [];
    const emailByUser = new Map(emails.map((e) => [e.id, e.email]));

    const items: ExplorerRow[] = sliced.map((r) => ({
      id: r.id.toString(),
      tenantId: r.tenantId,
      userId: r.userId,
      userEmail: r.userId ? emailByUser.get(r.userId) ?? null : null,
      action: r.action,
      resource: r.resource ?? null,
      resourceId: r.resourceId ?? null,
      status: r.status,
      ip: r.ip ?? null,
      userAgent: r.userAgent ?? null,
      traceId: r.traceId ?? null,
      metadata: r.metadata,
      createdAt: r.createdAt,
    }));

    const nextCursor = hasMore ? sliced[sliced.length - 1].id.toString() : null;
    return { items, nextCursor };
  }

  /**
   * Fetch a single event by id (BigInt) — used by the drawer drill-down.
   * Returns null if not found instead of throwing — explorer UI shows graceful empty.
   */
  async getById(id: bigint): Promise<ExplorerRow | null> {
    const r = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!r) return null;
    const u = r.userId
      ? await this.prisma.user.findUnique({ where: { id: r.userId }, select: { email: true } })
      : null;
    return {
      id: r.id.toString(),
      tenantId: r.tenantId,
      userId: r.userId,
      userEmail: u?.email ?? null,
      action: r.action,
      resource: r.resource ?? null,
      resourceId: r.resourceId ?? null,
      status: r.status,
      ip: r.ip ?? null,
      userAgent: r.userAgent ?? null,
      traceId: r.traceId ?? null,
      metadata: r.metadata,
      createdAt: r.createdAt,
    };
  }

  /**
   * Action counts grouped by action over the last N days (default 7).
   * Returns [{ action, count }], sorted by count desc.
   */
  async stats(days: number): Promise<Array<{ action: string; count: number }>> {
    const safeDays = Math.min(Math.max(days, 1), 90);
    const since = new Date(Date.now() - safeDays * 86400_000);
    const groups = await this.prisma.auditLog.groupBy({
      by: ['action'],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
    });
    return groups
      .map((g) => ({ action: g.action, count: g._count._all }))
      .sort((a, b) => b.count - a.count);
  }

  /**
   * Stream a CSV of matching rows. Returns a Readable that emits CSV bytes.
   * Caller pipes to res. Each chunk is one row (or the header).
   *
   * Why streaming: a 50k-row export buffered in memory would balloon API RSS.
   * We page in 1k chunks and push rows as they're read.
   */
  csvStream(filters: ExplorerFilters): Readable {
    const where = this.buildWhere(filters);
    const prisma = this.prisma;
    const log = this.logger;

    let pushedHeader = false;
    let cursor: bigint | undefined = filters.cursor;
    let pushedRows = 0;
    let userEmailCache = new Map<string, string>();

    const stream = new Readable({
      read() {},
    });

    (async () => {
      try {
        while (pushedRows < AuditExplorerService.MAX_EXPORT_ROWS) {
          const batch = await prisma.auditLog.findMany({
            where: {
              ...where,
              ...(cursor ? { id: { lt: cursor } } : {}),
            },
            orderBy: { id: 'desc' },
            take: 1000,
          });
          if (!batch.length) break;

          // batch email resolve
          const newIds = batch
            .map((r) => r.userId)
            .filter((u): u is string => !!u && !userEmailCache.has(u));
          if (newIds.length) {
            const users = await prisma.user.findMany({
              where: { id: { in: uniq(newIds) } },
              select: { id: true, email: true },
            });
            for (const u of users) userEmailCache.set(u.id, u.email);
          }

          if (!pushedHeader) {
            stream.push(
              CSV_HEADER.map(csvEscape).join(',') + '\n',
            );
            pushedHeader = true;
          }

          for (const r of batch) {
            const cells = [
              r.id.toString(),
              r.createdAt.toISOString(),
              r.tenantId ?? '',
              r.userId ?? '',
              (r.userId && userEmailCache.get(r.userId)) || '',
              r.action,
              r.resource ?? '',
              r.resourceId ?? '',
              String(r.status),
              r.ip ?? '',
              r.traceId ?? '',
              r.userAgent ?? '',
              r.metadata ? JSON.stringify(r.metadata) : '',
            ];
            stream.push(cells.map(csvEscape).join(',') + '\n');
            pushedRows++;
            if (pushedRows >= AuditExplorerService.MAX_EXPORT_ROWS) break;
          }
          cursor = batch[batch.length - 1].id;
          if (batch.length < 1000) break;
        }
        if (!pushedHeader) {
          // empty result — still emit header so a downloaded file is well-formed
          stream.push(CSV_HEADER.map(csvEscape).join(',') + '\n');
        }
        stream.push(null);
      } catch (e: any) {
        log.error(`csv export failed: ${e.message}`);
        // Best-effort terminator; client sees a partial file rather than a hang.
        stream.push(null);
      }
    })();

    return stream;
  }

  /**
   * Resolve an email to a userId. Returns null if unknown.
   * Used by controller to translate ?actor=<email> filters into userId lookups.
   */
  async resolveActorEmail(email: string): Promise<string | null> {
    const u = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    return u?.id ?? null;
  }

  private buildWhere(f: ExplorerFilters): Record<string, unknown> {
    const where: Record<string, unknown> = {};
    if (f.tenantId) where.tenantId = f.tenantId;
    if (f.actor) where.userId = f.actor;
    if (f.action) where.action = f.action;
    if (f.resource) where.resource = f.resource;
    if (f.resourceId) where.resourceId = f.resourceId;
    if (typeof f.status === 'number') where.status = f.status;
    if (f.since || f.until) {
      const range: Record<string, Date> = {};
      if (f.since) range.gte = f.since;
      if (f.until) range.lte = f.until;
      where.createdAt = range;
    }
    // cursor is composed in list() so callers that don't paginate (stats, export)
    // don't accidentally truncate to a partial window.
    return where;
  }
}

const CSV_HEADER = [
  'id',
  'createdAt',
  'tenantId',
  'userId',
  'userEmail',
  'action',
  'resource',
  'resourceId',
  'status',
  'ip',
  'traceId',
  'userAgent',
  'metadata',
];

function csvEscape(v: string): string {
  if (v == null) return '';
  const needsQuote = /[",\n\r]/.test(v);
  if (!needsQuote) return v;
  return `"${v.replace(/"/g, '""')}"`;
}

function uniq<T>(xs: T[]): T[] {
  return Array.from(new Set(xs));
}

function clampLimit(n: number | undefined): number {
  if (!n || !Number.isFinite(n)) return AuditExplorerService.DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(n), 1), AuditExplorerService.MAX_LIMIT);
}

// Re-export private constants for callers that want to introspect bounds.
// Kept on the class as static; the helper above falls back via prototype.
// (TS class private statics are accessed only within file; that's fine.)
declare module './audit-explorer.service' {
  // intentional: no augmentation, this stub keeps tooling quiet for downstream tests
}
