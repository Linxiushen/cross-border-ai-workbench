/**
 * ListingStudio namespace — drafts / generate / audit / publish.
 *
 * Backend controller `v1/listing/studio`. With global prefix `/api/v1`, the
 * full surface is `/api/v1/v1/listing/studio/...`.
 */
export type ListingMarketplace =
  | 'US' | 'UK' | 'DE' | 'JP' | 'FR' | 'IT' | 'ES' | 'CA';

export type ListingModelTier = 'haiku' | 'sonnet' | 'opus';
export type ListingDraftStatus =
  | 'draft' | 'generated' | 'audited' | 'published' | 'archived';

export interface CreateDraftInput {
  asin?: string;
  marketplace: ListingMarketplace | string;
  seedKeywords: string[];
  productFeatures: string[];
  brand?: string;
  category?: string;
}

export interface GenerateCopyInput {
  modelTier?: ListingModelTier;
  /** Tone / style hint; default "premium, benefit-led". */
  tone?: string;
}

export interface AuditDraftInput {
  /** Keyword bank for coverage analysis (default: draft seedKeywords). */
  keywordBank?: string[];
}

export interface ListDraftsQuery {
  limit?: number;
  cursor?: string;
  status?: ListingDraftStatus;
}

export interface ListingDraftVersion {
  id: string;
  draftId: string;
  version: number;
  title?: string | null;
  bullets?: string[] | null;
  description?: string | null;
  backendSearchTerms?: string | null;
  modelTier?: ListingModelTier | null;
  createdAt: string;
}

export interface ListingAuditReport {
  id: string;
  versionId: string;
  overallScore: number;
  scores: {
    relevance: number;
    benefit: number;
    keywordCoverage: number;
    readability: number;
    compliance: number;
    differentiation: number;
  };
  suggestions: Array<{ field: string; severity: 'info' | 'warn' | 'error'; message: string }>;
  createdAt: string;
}

export interface ListingDraft {
  id: string;
  tenantId: string;
  userId: string;
  asin?: string | null;
  marketplace: string;
  brand?: string | null;
  category?: string | null;
  seedKeywords: string[];
  productFeatures: string[];
  status: ListingDraftStatus;
  latestVersion?: ListingDraftVersion | null;
  latestAudit?: ListingAuditReport | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishResult {
  draftId: string;
  versionId: string;
  status: 'published';
  publishedAt: string;
}

export interface ListResult<T> {
  items: T[];
  nextCursor?: string | null;
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class ListingStudioNamespace {
  constructor(private readonly request: RequestFn) {}

  createDraft(input: CreateDraftInput) {
    return this.request<ListingDraft>('/v1/listing/studio/drafts', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listDrafts(query: ListDraftsQuery = {}) {
    const qs = new URLSearchParams();
    if (query.limit != null) qs.set('limit', String(query.limit));
    if (query.cursor) qs.set('cursor', query.cursor);
    if (query.status) qs.set('status', query.status);
    const suffix = qs.toString() ? `?${qs}` : '';
    return this.request<ListResult<ListingDraft>>(`/v1/listing/studio/drafts${suffix}`);
  }

  getDraft(id: string) {
    return this.request<ListingDraft>(
      `/v1/listing/studio/drafts/${encodeURIComponent(id)}`,
    );
  }

  /** LLM-generate title / bullets / description / backend search terms. */
  generate(id: string, input: GenerateCopyInput = {}) {
    return this.request<{ draft: ListingDraft; version: ListingDraftVersion }>(
      `/v1/listing/studio/drafts/${encodeURIComponent(id)}/generate`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  /** COSMO/Rufus 6-axis audit + suggestions for the latest version. */
  audit(id: string, input: AuditDraftInput = {}) {
    return this.request<{ draft: ListingDraft; audit: ListingAuditReport }>(
      `/v1/listing/studio/drafts/${encodeURIComponent(id)}/audit`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  publish(id: string) {
    return this.request<PublishResult>(
      `/v1/listing/studio/drafts/${encodeURIComponent(id)}/publish`,
      { method: 'POST' },
    );
  }
}
