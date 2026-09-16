import { Injectable, Logger } from '@nestjs/common';
import { extractReadable } from '../ingestion/html-readability';
import { resolveProvider } from './web-search.providers';
import {
  WebSearchOptions,
  WebSearchProvider,
  WebSearchProvenance,
  WebSearchResponse,
  WebSearchResult,
} from './web-search.types';

const DEFAULT_TIMEOUT_MS = Number(process.env.WEB_SEARCH_TIMEOUT_MS ?? 12_000);
const DEFAULT_COUNT = Number(process.env.WEB_SEARCH_MAX_RESULTS ?? 6);
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min — web results don't change minute-to-minute
const FETCH_MAX_BYTES = 5 * 1024 * 1024;

/**
 * WebSearchService — the bridge that gives the LLM real internet data.
 *
 * DeepSeek (and most LLM APIs) can't browse the web, so the pipelines used to
 * make the model "infer" facts → it fabricated ASIN / BSR / 搜索量. This service
 * fetches REAL results from a configured provider (Bocha / Tavily / Serper) and
 * exposes:
 *   - search()        — raw results + provenance (REST + MCP tool)
 *   - groundingBlock()— a compact text block to splice into an LLM prompt
 *   - fetchAndExtract — pull one page's main text (reuses the ingestion readability)
 *
 * Default provider is `mock`: it returns NOTHING with source:'unavailable'. That
 * is intentional — when no key is configured we must not pretend to have data.
 * Set WEB_SEARCH_PROVIDER + the matching *_API_KEY to go live.
 */
@Injectable()
export class WebSearchService {
  private readonly logger = new Logger(WebSearchService.name);
  private provider: WebSearchProvider = resolveProvider();
  private readonly cache = new Map<string, { at: number; resp: WebSearchResponse }>();

  /** True when a real provider is configured (not the mock, and it has its key). */
  isConfigured(): boolean {
    return this.provider.name !== 'mock' && this.provider.isConfigured();
  }

  providerName(): string {
    return this.provider.name;
  }

  /** Allow tests / runtime reconfig to inject a provider. */
  setProvider(p: WebSearchProvider): void {
    this.provider = p;
    this.cache.clear();
  }

  async search(query: string, opts: WebSearchOptions = {}): Promise<WebSearchResponse> {
    const q = (query ?? '').trim();
    if (!q) {
      return this.emptyResponse('', 'empty query');
    }
    if (!this.isConfigured()) {
      return this.emptyResponse(
        q,
        `联网搜索未配置(WEB_SEARCH_PROVIDER=${this.provider.name})。设置 WEB_SEARCH_PROVIDER=bocha|tavily|serper 并填对应 *_API_KEY 后即可返回真实网页结果。`,
      );
    }

    const cacheKey = `${this.provider.name}:${q}:${opts.count ?? DEFAULT_COUNT}:${opts.market ?? ''}:${opts.freshness ?? ''}`;
    const hit = this.cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return hit.resp;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const results = await this.provider.search(
        q,
        { count: opts.count ?? DEFAULT_COUNT, market: opts.market, freshness: opts.freshness },
        ctrl.signal,
      );
      const provenance: WebSearchProvenance = {
        source: 'real',
        provider: this.provider.name,
        confidence: results.length > 0 ? 0.8 : 0.3,
        note:
          results.length > 0
            ? `Live web results via ${this.provider.name}.`
            : `Provider ${this.provider.name} returned no results for this query.`,
        fetchedAt: new Date().toISOString(),
      };
      const resp: WebSearchResponse = { query: q, provider: this.provider.name, results, provenance };
      this.cache.set(cacheKey, { at: Date.now(), resp });
      return resp;
    } catch (e: any) {
      this.logger.warn(`web search failed (${this.provider.name}) q="${q.slice(0, 80)}": ${e?.message ?? e}`);
      return this.emptyResponse(q, `provider ${this.provider.name} error: ${e?.message ?? e}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Compact grounding block for prompt injection. Returns null when search is
   * unavailable or returns nothing — callers must treat null as "no grounding"
   * and fall back to their honest no-fabrication behavior (NOT invent data).
   */
  async groundingBlock(
    query: string,
    opts: WebSearchOptions = {},
  ): Promise<{ text: string; results: WebSearchResult[]; provenance: WebSearchProvenance } | null> {
    const resp = await this.search(query, opts);
    if (resp.results.length === 0) return null;
    const text = resp.results
      .map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}${r.url ? `\n(${r.url})` : ''}`)
      .join('\n\n');
    return { text, results: resp.results, provenance: resp.provenance };
  }

  /**
   * Fetch one URL and extract its main text (reuses the ingestion readability
   * extractor). SSRF-guarded + size-capped. Returns null on any failure.
   */
  async fetchAndExtract(url: string): Promise<{ title: string | null; text: string; url: string } | null> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || /^(127|10|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host)) {
      this.logger.warn(`fetchAndExtract blocked internal host: ${host}`);
      return null;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Neptune-WebSearch/1.0' }, signal: ctrl.signal });
      if (!res.ok) return null;
      const cl = res.headers.get('content-length');
      if (cl && parseInt(cl, 10) > FETCH_MAX_BYTES) return null;
      const html = await res.text();
      if (html.length > FETCH_MAX_BYTES) return null;
      const r = extractReadable(html);
      return { title: r.title, text: r.text, url };
    } catch (e: any) {
      this.logger.warn(`fetchAndExtract failed ${url}: ${e?.message ?? e}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private emptyResponse(query: string, note: string): WebSearchResponse {
    return {
      query,
      provider: this.provider.name,
      results: [],
      provenance: {
        source: 'unavailable',
        provider: this.provider.name,
        confidence: 0,
        note,
        fetchedAt: new Date().toISOString(),
      },
    };
  }
}
