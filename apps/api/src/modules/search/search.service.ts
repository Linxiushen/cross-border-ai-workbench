import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { getTracer } from '../../common/tracing/tracer';

/**
 * Universal search service —— parallel string-contains across tenant tables.
 *
 * Design:
 *  - We never read across tenants. Every Prisma `findMany` is scoped by
 *    `tenantId`; the caller pulls tenantId from JwtAuthGuard's req.user.
 *  - We use `mode: 'insensitive'` so the UX matches what users expect from
 *    a global search bar without forcing them to lowercase.
 *  - Ranking is "recency first" — Prisma orderBy on each table's natural
 *    timestamp, then we expose a normalized `score` in [0,1] so the
 *    frontend can sort groups consistently when it wants a flat list.
 *  - All five queries run in `Promise.all`, so the wall-clock cost is the
 *    slowest single query, not the sum.
 *  - The whole call is wrapped in an OTel span so stream-G dashboards can
 *    chart p95 of universal-search latency without us writing extra
 *    instrumentation in every route.
 */
@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(private readonly prisma: PrismaService) {}

  async universalSearch(
    tenantId: string,
    needle: string,
    types: readonly SearchType[],
    perTypeLimit: number,
  ): Promise<UniversalSearchResponse> {
    const tracer = getTracer('neptune');
    const span = tracer.startSpan('search.universal', {
      attributes: {
        'neptune.tenant_id': tenantId,
        'neptune.needle.len': needle.length,
        'neptune.types': types.join(','),
        'neptune.limit': perTypeLimit,
      },
    });
    const t0 = Date.now();
    try {
      const wanted = new Set(types);
      // Fan out — each task returns a SearchGroup or null. We filter null
      // afterwards so the caller still sees the requested type-order.
      const tasks: Array<Promise<SearchGroup | null>> = [
        wanted.has('draft')
          ? this.searchDrafts(tenantId, needle, perTypeLimit)
          : Promise.resolve(null),
        wanted.has('scan')
          ? this.searchScans(tenantId, needle, perTypeLimit)
          : Promise.resolve(null),
        wanted.has('conversation')
          ? this.searchConversations(tenantId, needle, perTypeLimit)
          : Promise.resolve(null),
        wanted.has('keyword')
          ? this.searchKeywords(tenantId, needle, perTypeLimit)
          : Promise.resolve(null),
        wanted.has('asin')
          ? this.searchAsins(tenantId, needle, perTypeLimit)
          : Promise.resolve(null),
      ];
      const settled = await Promise.allSettled(tasks);
      const groups: SearchGroup[] = [];
      let totalHits = 0;
      for (const r of settled) {
        if (r.status === 'fulfilled' && r.value) {
          groups.push(r.value);
          totalHits += r.value.total;
        } else if (r.status === 'rejected') {
          // One slow/broken table shouldn't sink the whole search request —
          // log and keep going. The frontend renders an empty group.
          this.logger.warn(`search subquery failed: ${String(r.reason)}`);
        }
      }
      const took = Date.now() - t0;
      span.setAttribute('neptune.hits', totalHits);
      span.setAttribute('neptune.took_ms', took);
      return { q: needle, types: [...types], took_ms: took, groups };
    } finally {
      span.end();
    }
  }

  private async searchDrafts(
    tenantId: string,
    needle: string,
    take: number,
  ): Promise<SearchGroup> {
    const rows = await this.prisma.listingDraft.findMany({
      where: {
        tenantId,
        OR: [
          { asin: { contains: needle, mode: 'insensitive' } },
          { brand: { contains: needle, mode: 'insensitive' } },
          { category: { contains: needle, mode: 'insensitive' } },
          { marketplace: { contains: needle, mode: 'insensitive' } },
          { status: { contains: needle, mode: 'insensitive' } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take,
      select: {
        id: true,
        asin: true,
        brand: true,
        category: true,
        marketplace: true,
        status: true,
        updatedAt: true,
        createdAt: true,
      },
    });
    return {
      type: 'draft',
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        title: r.asin ?? r.brand ?? `Draft ${r.id.slice(0, 6)}`,
        subtitle: [r.brand, r.category, r.marketplace].filter(Boolean).join(' · ') || null,
        badge: r.status,
        href: `/listing-studio?draft=${r.id}`,
        timestamp: r.updatedAt.toISOString(),
        score: recencyScore(r.updatedAt),
      })),
    };
  }

  private async searchScans(
    tenantId: string,
    needle: string,
    take: number,
  ): Promise<SearchGroup> {
    const rows = await this.prisma.opportunityScan.findMany({
      where: {
        tenantId,
        OR: [
          { seedQuery: { contains: needle, mode: 'insensitive' } },
          { category: { contains: needle, mode: 'insensitive' } },
          { marketplace: { contains: needle, mode: 'insensitive' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        seedQuery: true,
        category: true,
        marketplace: true,
        status: true,
        createdAt: true,
      },
    });
    return {
      type: 'scan',
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        title: r.seedQuery ?? r.category ?? `Scan ${r.id.slice(0, 6)}`,
        subtitle: [r.category, r.marketplace].filter(Boolean).join(' · ') || null,
        badge: String(r.status),
        href: `/opportunity-finder/scans/${r.id}`,
        timestamp: r.createdAt.toISOString(),
        score: recencyScore(r.createdAt),
      })),
    };
  }

  private async searchConversations(
    tenantId: string,
    needle: string,
    take: number,
  ): Promise<SearchGroup> {
    const rows = await this.prisma.conversation.findMany({
      where: {
        tenantId,
        archived: false,
        OR: [{ title: { contains: needle, mode: 'insensitive' } }],
      },
      orderBy: [{ lastMessageAt: 'desc' }, { createdAt: 'desc' }],
      take,
      select: {
        id: true,
        title: true,
        pinned: true,
        lastMessageAt: true,
        createdAt: true,
      },
    });
    return {
      type: 'conversation',
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        title: r.title ?? `Conversation ${r.id.slice(0, 6)}`,
        subtitle: r.pinned ? 'Pinned' : null,
        badge: null,
        href: `/chat?c=${r.id}`,
        timestamp: (r.lastMessageAt ?? r.createdAt).toISOString(),
        score: recencyScore(r.lastMessageAt ?? r.createdAt),
      })),
    };
  }

  private async searchKeywords(
    tenantId: string,
    needle: string,
    take: number,
  ): Promise<SearchGroup> {
    const rows = await this.prisma.keywordTerm.findMany({
      where: {
        tenantId,
        OR: [
          { term: { contains: needle, mode: 'insensitive' } },
          { marketplace: { contains: needle, mode: 'insensitive' } },
          { intent: { contains: needle, mode: 'insensitive' } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take,
      select: {
        id: true,
        term: true,
        marketplace: true,
        intent: true,
        searchVolume: true,
        updatedAt: true,
      },
    });
    return {
      type: 'keyword',
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        title: r.term,
        subtitle:
          [
            r.marketplace,
            r.intent,
            r.searchVolume != null ? `${r.searchVolume.toLocaleString()}/mo` : null,
          ]
            .filter(Boolean)
            .join(' · ') || null,
        badge: r.intent ?? null,
        href: `/keyword-intel?q=${encodeURIComponent(r.term)}`,
        timestamp: r.updatedAt.toISOString(),
        score: recencyScore(r.updatedAt),
      })),
    };
  }

  private async searchAsins(
    tenantId: string,
    needle: string,
    take: number,
  ): Promise<SearchGroup> {
    const rows = await this.prisma.asinSnapshot.findMany({
      where: {
        tenantId,
        OR: [
          { asin: { contains: needle, mode: 'insensitive' } },
          { title: { contains: needle, mode: 'insensitive' } },
        ],
      },
      orderBy: { takenAt: 'desc' },
      take,
      select: {
        id: true,
        asin: true,
        title: true,
        bsr: true,
        priceCents: true,
        rating: true,
        reviewCount: true,
        scanId: true,
        takenAt: true,
      },
    });
    return {
      type: 'asin',
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        title: `${r.asin} — ${truncate(r.title, 60)}`,
        subtitle: formatAsinMeta(r),
        badge: r.bsr != null ? `BSR #${r.bsr.toLocaleString()}` : null,
        href: `/opportunity-finder/scans/${r.scanId}`,
        timestamp: r.takenAt.toISOString(),
        score: recencyScore(r.takenAt),
      })),
    };
  }
}

/** Map a Date to (0, 1] where "now" → 1 and 30+ days old → ~0.05. */
function recencyScore(d: Date | null): number {
  if (!d) return 0;
  const ageHours = (Date.now() - d.getTime()) / 3_600_000;
  // exponential decay with 7-day half-life
  return Number(Math.exp(-ageHours / (24 * 7)).toFixed(4));
}

function truncate(s: string, n: number): string {
  if (!s) return '';
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

function formatAsinMeta(r: {
  priceCents: number | null;
  rating: number | null;
  reviewCount: number | null;
}): string | null {
  const parts: string[] = [];
  if (r.priceCents != null) parts.push(`$${(r.priceCents / 100).toFixed(2)}`);
  if (r.rating != null) parts.push(`★ ${r.rating.toFixed(1)}`);
  if (r.reviewCount != null) parts.push(`${r.reviewCount.toLocaleString()} reviews`);
  return parts.length ? parts.join(' · ') : null;
}

export const SEARCH_TYPES = ['draft', 'scan', 'conversation', 'keyword', 'asin'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchItem {
  id: string;
  title: string;
  subtitle: string | null;
  badge: string | null;
  href: string;
  timestamp: string;
  score: number;
}

export interface SearchGroup {
  type: SearchType;
  total: number;
  items: SearchItem[];
}

export interface UniversalSearchResponse {
  q: string;
  types: SearchType[];
  took_ms: number;
  groups: SearchGroup[];
}
