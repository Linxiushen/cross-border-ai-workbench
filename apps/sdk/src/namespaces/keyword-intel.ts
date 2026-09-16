/**
 * KeywordIntel namespace — Reverse-ASIN / seed expansion / trackers / clusters.
 *
 * Backend routes (controller prefix `v1/keyword/intel`, global prefix `api/v1`)
 * resolve to `/api/v1/v1/keyword/intel/...`. Because the parent SDK already
 * prepends `/api/v1`, this namespace passes `/v1/keyword/intel/...`.
 */
export type Marketplace =
  | 'US' | 'UK' | 'DE' | 'JP' | 'FR' | 'IT' | 'ES' | 'CA' | 'MX' | 'AU';

export interface ReverseAsinInput {
  asins: string[];
  marketplace: Marketplace | string;
}

export interface ExpandSeedInput {
  seedKeywords: string[];
  marketplace: Marketplace | string;
}

export interface CreateTrackerInput {
  asin: string;
  keywords: string[];
  marketplace: Marketplace | string;
  frequency?: 'hourly' | 'daily' | 'weekly';
}

export interface ListTermsQuery {
  q?: string;
  cluster?: string;
  minVolume?: number;
  limit?: number;
  cursor?: string;
}

export interface KeywordTracker {
  id: string;
  tenantId: string;
  asin: string;
  marketplace: string;
  frequency: string;
  createdAt: string;
  keywords?: string[];
  history?: Array<{ keyword: string; rank: number | null; capturedAt: string }>;
}

export interface KeywordTerm {
  id: string;
  tenantId: string;
  term: string;
  marketplace: string;
  searchVolume: number | null;
  clusterId: string | null;
  createdAt: string;
}

export interface KeywordCluster {
  id: string;
  label: string;
  termIds: string[];
  size: number;
  narrative?: string;
}

export interface ReverseAsinResult {
  jobId: string;
  persistedTerms: number;
  clusters: KeywordCluster[];
}

export interface ExpandResult {
  count: number;
  terms: KeywordTerm[];
}

export interface ListTermsResult {
  items: KeywordTerm[];
  nextCursor?: string | null;
}

export interface ClusterRecomputeResult {
  count: number;
  clusters: KeywordCluster[];
}

export interface RankSnapshot {
  keyword: string;
  rank: number | null;
  capturedAt: string;
}

export interface NarrativeResult {
  clusterId: string;
  narrative: string;
  suggestions?: string[];
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class KeywordIntelNamespace {
  constructor(private readonly request: RequestFn) {}

  /** Reverse-ASIN: infer which keywords competitor ASINs are ranking on. */
  reverseAsin(input: ReverseAsinInput) {
    return this.request<ReverseAsinResult>('/v1/keyword/intel/reverse-asin', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Seed expand: LLM expands seed keywords into themed long-tail terms. */
  expand(input: ExpandSeedInput) {
    return this.request<ExpandResult>('/v1/keyword/intel/expand', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Create a rank-tracker for an ASIN + keyword list. */
  createTracker(input: CreateTrackerInput) {
    return this.request<{ tracker: KeywordTracker }>('/v1/keyword/intel/trackers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Fetch the latest tracker + rank history for an ASIN. */
  getTracker(asin: string) {
    return this.request<KeywordTracker>(
      `/v1/keyword/intel/trackers/${encodeURIComponent(asin)}`,
    );
  }

  /** Paginated list of KeywordTerm rows. */
  listTerms(query: ListTermsQuery = {}) {
    const qs = new URLSearchParams();
    if (query.q) qs.set('q', query.q);
    if (query.cluster) qs.set('cluster', query.cluster);
    if (query.minVolume != null) qs.set('minVolume', String(query.minVolume));
    if (query.limit != null) qs.set('limit', String(query.limit));
    if (query.cursor) qs.set('cursor', query.cursor);
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<ListTermsResult>(`/v1/keyword/intel/terms${suffix}`);
  }

  /** LLM-generated narrative + suggestions for a cluster. */
  narrateCluster(clusterId: string) {
    return this.request<NarrativeResult>(
      `/v1/keyword/intel/clusters/${encodeURIComponent(clusterId)}/narrate`,
      { method: 'POST' },
    );
  }

  /** Re-cluster a set of term ids using vector embeddings. */
  recomputeClusters(termIds: string[]) {
    return this.request<ClusterRecomputeResult>('/v1/keyword/intel/clusters/recompute', {
      method: 'POST',
      body: JSON.stringify({ termIds }),
    });
  }

  /** Trigger an immediate rank snapshot for all tracked keywords. */
  snapshotTracker(trackerId: string) {
    return this.request<{ count: number; snapshots: RankSnapshot[] }>(
      `/v1/keyword/intel/trackers/${encodeURIComponent(trackerId)}/snapshot`,
      { method: 'POST' },
    );
  }
}
