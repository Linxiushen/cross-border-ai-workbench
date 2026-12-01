/**
 * Web search — shared types.
 *
 * The whole point of this module: DeepSeek's API (and most LLM APIs) cannot
 * browse the web. To stop the keyword / opportunity / review pipelines from
 * fabricating ASIN / BSR / 搜索量, we fetch REAL web results from a configured
 * provider and feed them to the model as grounding context.
 */

export type WebSearchProviderName = 'mock' | 'qwen' | 'bocha' | 'tavily' | 'serper';

export interface WebSearchResult {
  title: string;
  url: string;
  /** Short text snippet / summary from the provider. */
  snippet: string;
  /** ISO date the page was published, when the provider reports it. */
  publishedDate?: string;
  /** Source site / domain, when reported. */
  source?: string;
}

/** Provenance so every consumer (REST / MCP / pipelines) labels data honestly. */
export interface WebSearchProvenance {
  /** 'real' once a live provider answered; 'unavailable' when running on the mock. */
  source: 'real' | 'unavailable';
  provider: WebSearchProviderName;
  confidence: number;
  note: string;
  /** ISO timestamp the search was executed (set by the service, not the script). */
  fetchedAt?: string;
}

export interface WebSearchResponse {
  query: string;
  provider: WebSearchProviderName;
  results: WebSearchResult[];
  provenance: WebSearchProvenance;
}

export interface WebSearchOptions {
  signal?: AbortSignal;
  /** Max results to return (provider-clamped). */
  count?: number;
  /** Market / locale hint, e.g. 'en-US', 'zh-CN'. Passed through where the provider supports it. */
  market?: string;
  /** Freshness window hint where supported: 'day' | 'week' | 'month' | 'year'. */
  freshness?: 'day' | 'week' | 'month' | 'year';
}

/** A single provider adapter. Pure I/O — no DB, no LLM. */
export interface WebSearchProvider {
  readonly name: WebSearchProviderName;
  /** True when the provider has the credentials it needs to make a live call. */
  isConfigured(): boolean;
  search(query: string, opts: WebSearchOptions, signal: AbortSignal): Promise<WebSearchResult[]>;
}
