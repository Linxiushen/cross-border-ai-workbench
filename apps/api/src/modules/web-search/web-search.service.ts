import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { readResponseBytes, requestPublicHttp } from '../../common/public-http';
import { abortable } from '../../common/abortable';
import { extractReadable } from '../ingestion/html-readability';
import { resolveProvider } from './web-search.providers';
import {
  WebSearchOptions,
  WebSearchProvider,
  WebSearchProvenance,
  WebSearchResponse,
  WebSearchResult,
} from './web-search.types';

const timeoutSetting = Number(process.env.WEB_SEARCH_TIMEOUT_MS ?? 12_000);
const countSetting = Number(process.env.WEB_SEARCH_MAX_RESULTS ?? 6);
const DEFAULT_TIMEOUT_MS = Number.isFinite(timeoutSetting) && timeoutSetting > 0 ? Math.min(timeoutSetting, 60_000) : 12_000;
const DEFAULT_COUNT = Number.isFinite(countSetting) ? Math.max(1, Math.min(20, Math.floor(countSetting))) : 6;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min — web results don't change minute-to-minute
const FETCH_MAX_BYTES = 5 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;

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

  constructor(private readonly http: GatewayHttpService = new GatewayHttpService()) {}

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
    opts.signal?.throwIfAborted();
    const q = (query ?? '').trim();
    if (q.length > 2000) throw new BadRequestException('Search query exceeds 2000 characters');
    if (!q) {
      return this.emptyResponse('', 'empty query');
    }
    if (!this.isConfigured()) {
      return this.emptyResponse(
        q,
        `联网搜索未配置(WEB_SEARCH_PROVIDER=${this.provider.name})。设置 WEB_SEARCH_PROVIDER=bocha|tavily|serper 并填对应 *_API_KEY 后即可返回真实网页结果。`,
      );
    }

    const provider = this.provider;
    const count = Math.max(1, Math.min(20, Math.floor(Number(opts.count) || DEFAULT_COUNT || 6)));
    const cacheKey = JSON.stringify([provider.name, q, count, opts.market ?? '', opts.freshness ?? '']);
    const hit = this.cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      this.cache.delete(cacheKey); this.cache.set(cacheKey, hit);
      return structuredClone(hit.resp);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    const signal = opts.signal ? AbortSignal.any([opts.signal, ctrl.signal]) : ctrl.signal;
    try {
      const results = await abortable(() => provider.search(
        q,
        { count, market: opts.market, freshness: opts.freshness },
        signal,
      ), signal);
      signal.throwIfAborted();
      const provenance: WebSearchProvenance = {
        source: 'real',
        provider: provider.name,
        confidence: results.length > 0 ? 0.8 : 0.3,
        note:
          results.length > 0
            ? `Live web results via ${provider.name}.`
            : `Provider ${provider.name} returned no results for this query.`,
        fetchedAt: new Date().toISOString(),
      };
      const resp: WebSearchResponse = { query: q, provider: provider.name, results: results.slice(0, count).map((r) => ({
        title: String(r.title ?? '').slice(0, 512), url: String(r.url ?? '').slice(0, 2048), snippet: String(r.snippet ?? '').slice(0, 4000),
        ...(r.source ? { source: String(r.source).slice(0, 256) } : {}),
        ...(r.publishedDate ? { publishedDate: String(r.publishedDate).slice(0, 100) } : {}),
      })), provenance };
      if (this.provider === provider) {
        this.cache.set(cacheKey, { at: Date.now(), resp: structuredClone(resp) });
        while (this.cache.size > MAX_CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
      }
      return resp;
    } catch (e: any) {
      opts.signal?.throwIfAborted();
      this.logger.warn(`web search failed (${provider.name})`);
      return this.emptyResponse(q, 'Search provider request failed', provider.name);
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
  async fetchAndExtract(url: string, parentSignal?: AbortSignal): Promise<{ title: string | null; text: string; url: string } | null> {
    parentSignal?.throwIfAborted();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    const signal = parentSignal ? AbortSignal.any([parentSignal, ctrl.signal]) : ctrl.signal;
    try {
      const res = await requestPublicHttp(this.http, url, { headers: { 'User-Agent': 'Neptune-WebSearch/1.0' }, signal, timeoutMs: DEFAULT_TIMEOUT_MS, maxResponseBytes: FETCH_MAX_BYTES, maxRedirects: 3 });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return null; }
      const html = (await readResponseBytes(res, FETCH_MAX_BYTES, signal)).toString('utf8');
      signal.throwIfAborted();
      const r = extractReadable(html);
      return { title: r.title, text: r.text, url };
    } catch (e: any) {
      parentSignal?.throwIfAborted();
      this.logger.warn('fetchAndExtract request failed or was blocked');
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private emptyResponse(query: string, note: string, provider = this.provider.name): WebSearchResponse {
    return {
      query,
      provider,
      results: [],
      provenance: {
        source: 'unavailable',
        provider,
        confidence: 0,
        note,
        fetchedAt: new Date().toISOString(),
      },
    };
  }
}
