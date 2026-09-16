/**
 * ReviewMining (VOC) namespace.
 *
 * Backend controller `@Controller('review-mining')`. With global prefix
 * `/api/v1`, the surface is `/api/v1/review-mining/...`.
 */
export type ReviewMarketplace =
  | 'US' | 'UK' | 'DE' | 'JP' | 'FR' | 'IT' | 'ES' | 'CA' | 'MX' | 'AU';

export type ReviewSource = 'sp_api' | 'scrape' | 'upload';
export type ReviewSentiment = 'positive' | 'neutral' | 'negative';

export interface IngestReviewsInput {
  asin: string;
  marketplace: ReviewMarketplace | string;
  source?: ReviewSource;
}

export interface ClusterReviewsInput {
  asin: string;
  /** ISO timestamp — only analyse reviews after this date. */
  since?: string;
}

export interface ListReviewsQuery {
  asin: string;
  sentiment?: ReviewSentiment;
  theme?: string;
  page?: number;
  pageSize?: number;
}

export interface ReviewRow {
  id: string;
  asin: string;
  rating: number;
  title?: string | null;
  body: string;
  sentiment?: ReviewSentiment | null;
  themeLabel?: string | null;
  reviewerName?: string | null;
  reviewedAt?: string | null;
}

export interface ReviewListResult {
  items: ReviewRow[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ReviewThemeReport {
  id: string;
  asin: string;
  marketplace: string;
  generatedAt: string;
  reviewsAnalyzed: number;
  painPoints: Array<{ label: string; severity: number; sampleQuotes?: string[] }>;
  featureRequests: Array<{ label: string; weight: number }>;
  usageScenarios: Array<{ label: string; weight: number }>;
  positives?: Array<{ label: string; weight: number }>;
}

export interface IngestResult {
  jobId: string;
  enqueued: number;
}

export interface PushToListingResult {
  reportId: string;
  draftId: string;
  linkedAt: string;
}

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export class ReviewMiningNamespace {
  constructor(private readonly request: RequestFn) {}

  /** Kick off review ingestion (SP-API / scrape / uploaded CSV). */
  ingest(input: IngestReviewsInput) {
    return this.request<IngestResult>('/review-mining/ingest', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Embedding cluster + LLM theme labelling — returns a ReviewThemeReport. */
  cluster(input: ClusterReviewsInput) {
    return this.request<ReviewThemeReport>('/review-mining/cluster', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Latest ReviewThemeReport for an ASIN. */
  getLatestReport(asin: string) {
    return this.request<ReviewThemeReport>(
      `/review-mining/reports/${encodeURIComponent(asin)}`,
    );
  }

  /** Paginated raw reviews for an ASIN. */
  listReviews(query: ListReviewsQuery) {
    const qs = new URLSearchParams();
    qs.set('asin', query.asin);
    if (query.sentiment) qs.set('sentiment', query.sentiment);
    if (query.theme) qs.set('theme', query.theme);
    if (query.page != null) qs.set('page', String(query.page));
    if (query.pageSize != null) qs.set('pageSize', String(query.pageSize));
    return this.request<ReviewListResult>(`/review-mining/reviews?${qs}`);
  }

  /** Push pain-point suggestions from a report to a Listing-Studio draft. */
  pushToListing(reportId: string, draftId: string) {
    return this.request<PushToListingResult>(
      `/review-mining/reports/${encodeURIComponent(reportId)}/push-to-listing`,
      { method: 'POST', body: JSON.stringify({ draftId }) },
    );
  }
}
