/**
 * OpportunityFinder namespace — niche scans, briefs, watchlist promotion.
 *
 * Backend controller `v1/opportunity/finder` (global prefix `/api/v1`).
 */
export interface OpportunityFilters {
  minRevenueCents?: number;
  maxReviews?: number;
  minRating?: number;
  priceMinCents?: number;
  priceMaxCents?: number;
  maxAsins?: number;
}

export interface CreateScanInput {
  seedQuery?: string;
  category?: string;
  marketplace: string;
  filters?: OpportunityFilters;
}

export interface OpportunityScan {
  id: string;
  tenantId: string;
  userId: string;
  seedQuery?: string | null;
  category?: string | null;
  marketplace: string;
  filters: OpportunityFilters | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  createdAt: string;
  topNiches?: NicheSummary[];
}

export interface NicheSummary {
  id: string;
  scanId: string;
  label: string;
  score: number;
  asinCount: number;
  estMonthlyRevenueCents?: number | null;
  avgReviews?: number | null;
  avgRating?: number | null;
}

export interface AsinSnapshot {
  id: string;
  asin: string;
  scanId: string;
  nicheId?: string | null;
  title?: string | null;
  brand?: string | null;
  priceCents?: number | null;
  reviews?: number | null;
  rating?: number | null;
  bsr?: number | null;
  imageUrl?: string | null;
  capturedAt: string;
}

export interface OpportunityBrief {
  id: string;
  nicheId: string;
  avatar: string;
  competitorWeaknesses: string[];
  uniqueSellingPoints: string[];
  riskNotes?: string;
  generatedAt: string;
}

export interface ListScansQuery {
  limit?: number;
  cursor?: string;
}

export interface AsinSnapshotQuery {
  niche?: string;
  asin?: string;
  scanId?: string;
  limit?: number;
  cursor?: string;
}

export interface GenerateBriefInput {
  extraConstraints?: string;
}

export interface PromoteToWatchlistInput {
  topN?: number;
  tags?: string[];
  note?: string;
}

export interface PromoteResult {
  nicheId: string;
  promoted: number;
  watchlistItemIds: string[];
}

export interface ListResult<T> {
  items: T[];
  nextCursor?: string | null;
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class OpportunityFinderNamespace {
  constructor(private readonly request: RequestFn) {}

  createScan(input: CreateScanInput) {
    return this.request<{ scan: OpportunityScan }>('/v1/opportunity/finder/scans', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listScans(query: ListScansQuery = {}) {
    const qs = new URLSearchParams();
    if (query.limit != null) qs.set('limit', String(query.limit));
    if (query.cursor) qs.set('cursor', query.cursor);
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<ListResult<OpportunityScan>>(`/v1/opportunity/finder/scans${suffix}`);
  }

  getScan(id: string) {
    return this.request<OpportunityScan>(
      `/v1/opportunity/finder/scans/${encodeURIComponent(id)}`,
    );
  }

  /** Manually re-run a scan (idempotent — clears prior snapshots / niches). */
  runScan(id: string) {
    return this.request<OpportunityScan>(
      `/v1/opportunity/finder/scans/${encodeURIComponent(id)}/run`,
      { method: 'POST' },
    );
  }

  /** LLM-generated brief (avatar / competitor weakness / USP). */
  generateBrief(nicheId: string, input: GenerateBriefInput = {}) {
    return this.request<{ brief: OpportunityBrief }>(
      `/v1/opportunity/finder/niches/${encodeURIComponent(nicheId)}/brief`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  /** Promote a niche's top-N ASINs to the Watchlist. */
  promoteToWatchlist(nicheId: string, input: PromoteToWatchlistInput = {}) {
    return this.request<PromoteResult>(
      `/v1/opportunity/finder/niches/${encodeURIComponent(nicheId)}/watch`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  listAsinSnapshots(query: AsinSnapshotQuery = {}) {
    const qs = new URLSearchParams();
    if (query.niche) qs.set('niche', query.niche);
    if (query.asin) qs.set('asin', query.asin);
    if (query.scanId) qs.set('scanId', query.scanId);
    if (query.limit != null) qs.set('limit', String(query.limit));
    if (query.cursor) qs.set('cursor', query.cursor);
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<ListResult<AsinSnapshot>>(
      `/v1/opportunity/finder/asin-snapshots${suffix}`,
    );
  }
}
