/**
 * Web search provider adapters.
 *
 * Each adapter normalizes a third-party search API into WebSearchResult[]. All
 * are thin REST calls over the global `fetch` (Node ≥ 20). Selection is by env
 * `WEB_SEARCH_PROVIDER`; default is `mock` so the module is safe out of the box
 * and NEVER fabricates — the mock returns an empty list with an honest note.
 *
 * To enable a real provider, set:
 *   WEB_SEARCH_PROVIDER=qwen    + DASHSCOPE_API_KEY  (通义千问 enable_search，阿里云自家，ECS 直连，RMB，推荐)
 *   WEB_SEARCH_PROVIDER=bocha   + BOCHA_API_KEY      (博查，国内可直连，RMB 计费)
 *   WEB_SEARCH_PROVIDER=tavily  + TAVILY_API_KEY     (LLM-oriented, 海外)
 *   WEB_SEARCH_PROVIDER=serper  + SERPER_API_KEY     (Google 结果, 需可访问 Google)
 */
import { WebSearchOptions, WebSearchProvider, WebSearchProviderName, WebSearchResult } from './web-search.types';

function clampCount(n: number | undefined, fallback = 6): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : fallback;
  return Math.min(20, Math.max(1, v));
}

/** Mock — no network. Returns nothing + signals "not configured". Honest by design. */
export class MockSearchProvider implements WebSearchProvider {
  readonly name: WebSearchProviderName = 'mock';
  isConfigured(): boolean {
    return false;
  }
  async search(): Promise<WebSearchResult[]> {
    return [];
  }
}

/**
 * Parse a DashScope native generation response (with enable_search) into
 * WebSearchResult[]. Pure function so it's unit-testable without network.
 *
 * Shape (verified live):
 *   output.choices[0].message.content        — the model's searched answer
 *   output.search_info.search_results[]      — [{ title, url, site_name, index }]
 *
 * We surface BOTH: a leading "summary" result carrying the synthesized real-time
 * answer (most info-dense for grounding, since the raw results have no snippets),
 * followed by each real source link.
 */
export function parseQwenResponse(json: any, count = 6): WebSearchResult[] {
  const out: WebSearchResult[] = [];
  const answer =
    json?.output?.choices?.[0]?.message?.content ??
    (typeof json?.output?.text === 'string' ? json.output.text : '');
  if (typeof answer === 'string' && answer.trim()) {
    out.push({
      title: '通义千问 联网检索摘要',
      url: '',
      snippet: answer.trim().slice(0, 2000),
      source: 'qwen',
    });
  }
  const results: any[] = json?.output?.search_info?.search_results ?? [];
  for (const r of results) {
    const url = String(r?.url ?? '');
    if (!url) continue;
    out.push({
      title: String(r?.title ?? '').slice(0, 300),
      url,
      snippet: '',
      source: r?.site_name && r.site_name !== '无' ? String(r.site_name) : undefined,
    });
  }
  return out.slice(0, Math.max(1, count) + 1); // +1 to keep the summary alongside `count` sources
}

/**
 * 通义千问 Qwen (Alibaba DashScope) with native enable_search.
 *   POST https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation
 *   Authorization: Bearer <DASHSCOPE_API_KEY>
 *   body { model, input.messages, parameters.enable_search + search_options }
 *
 * Alibaba-native → ECS 直连、RMB 计费、无需出网代理。`enable_search` 即 DeepSeek
 * 缺失的"强制联网"开关。Model id via QWEN_MODEL (default qwen-max).
 */
export class QwenSearchProvider implements WebSearchProvider {
  readonly name: WebSearchProviderName = 'qwen';
  private readonly key = (process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY || '').trim();
  // Web search is just "summarize the live search hits into bullet points" — it does
  // NOT need the heaviest model. qwen-max takes ~20-30s per call (it's a full LLM
  // generation), which stalls the whole agent turn. Use a fast model here, decoupled
  // from QWEN_MODEL (which category-research enrichment still uses at qwen-max).
  // Override via WEB_SEARCH_MODEL; default qwen-turbo (~3-5s).
  private readonly model = process.env.WEB_SEARCH_MODEL?.trim() || 'qwen-turbo';
  private readonly endpoint =
    process.env.QWEN_BASE_URL?.trim() ||
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation';

  isConfigured(): boolean {
    return this.key.length > 0;
  }

  async search(query: string, opts: WebSearchOptions, signal: AbortSignal): Promise<WebSearchResult[]> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        input: {
          messages: [
            {
              role: 'system',
              content:
                '你是联网检索助手。根据实时搜索结果,简明列出与用户查询最相关的真实信息要点' +
                '(产品/竞品/趋势/价格/数据),用要点而非寒暄,并尽量给出来源。',
            },
            { role: 'user', content: query },
          ],
        },
        parameters: {
          enable_search: true,
          search_options: { forced_search: true, enable_source: true, enable_citation: false },
          result_format: 'message',
        },
      }),
      signal,
    });
    if (!res.ok) throw new Error(`Qwen/DashScope HTTP ${res.status}`);
    const json: any = await res.json();
    if (json?.code) throw new Error(`Qwen/DashScope error ${json.code}: ${json.message ?? ''}`);
    return parseQwenResponse(json, clampCount(opts.count));
  }
}

/**
 * 博查 Bocha AI Web Search — https://bochaai.com (Bing-shaped response).
 *   POST https://api.bochaai.com/v1/web-search
 *   Authorization: Bearer <key>
 *   body { query, summary, count, freshness }
 *   resp { data: { webPages: { value: [{ name, url, snippet, summary, datePublished, siteName }] } } }
 */
export class BochaSearchProvider implements WebSearchProvider {
  readonly name: WebSearchProviderName = 'bocha';
  private readonly key = process.env.BOCHA_API_KEY?.trim() || '';
  private readonly endpoint = process.env.BOCHA_BASE_URL?.trim() || 'https://api.bochaai.com/v1/web-search';

  isConfigured(): boolean {
    return this.key.length > 0;
  }

  async search(query: string, opts: WebSearchOptions, signal: AbortSignal): Promise<WebSearchResult[]> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        summary: true,
        count: clampCount(opts.count),
        freshness: opts.freshness ?? 'noLimit',
      }),
      signal,
    });
    if (!res.ok) throw new Error(`Bocha HTTP ${res.status}`);
    const json: any = await res.json();
    const value: any[] = json?.data?.webPages?.value ?? [];
    return value.map((v) => ({
      title: String(v?.name ?? '').slice(0, 300),
      url: String(v?.url ?? ''),
      snippet: String(v?.summary ?? v?.snippet ?? '').slice(0, 1200),
      publishedDate: v?.datePublished ?? undefined,
      source: v?.siteName ?? undefined,
    }));
  }
}

/**
 * Tavily — https://tavily.com (built for LLM/agent retrieval).
 *   POST https://api.tavily.com/search
 *   body { api_key, query, max_results, search_depth }
 *   resp { results: [{ title, url, content, score, published_date? }] }
 */
export class TavilySearchProvider implements WebSearchProvider {
  readonly name: WebSearchProviderName = 'tavily';
  private readonly key = process.env.TAVILY_API_KEY?.trim() || '';
  private readonly endpoint = process.env.TAVILY_BASE_URL?.trim() || 'https://api.tavily.com/search';

  isConfigured(): boolean {
    return this.key.length > 0;
  }

  async search(query: string, opts: WebSearchOptions, signal: AbortSignal): Promise<WebSearchResult[]> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: this.key,
        query,
        max_results: clampCount(opts.count),
        search_depth: 'basic',
        include_answer: false,
      }),
      signal,
    });
    if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
    const json: any = await res.json();
    const results: any[] = json?.results ?? [];
    return results.map((r) => ({
      title: String(r?.title ?? '').slice(0, 300),
      url: String(r?.url ?? ''),
      snippet: String(r?.content ?? '').slice(0, 1200),
      publishedDate: r?.published_date ?? undefined,
    }));
  }
}

/**
 * Serper — https://serper.dev (Google SERP).
 *   POST https://google.serper.dev/search
 *   X-API-KEY: <key>
 *   body { q, num, gl }
 *   resp { organic: [{ title, link, snippet, date? }] }
 */
export class SerperSearchProvider implements WebSearchProvider {
  readonly name: WebSearchProviderName = 'serper';
  private readonly key = process.env.SERPER_API_KEY?.trim() || '';
  private readonly endpoint = process.env.SERPER_BASE_URL?.trim() || 'https://google.serper.dev/search';

  isConfigured(): boolean {
    return this.key.length > 0;
  }

  async search(query: string, opts: WebSearchOptions, signal: AbortSignal): Promise<WebSearchResult[]> {
    const gl = (opts.market ?? '').split('-')[1]?.toLowerCase();
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'X-API-KEY': this.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: query, num: clampCount(opts.count), ...(gl ? { gl } : {}) }),
      signal,
    });
    if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
    const json: any = await res.json();
    const organic: any[] = json?.organic ?? [];
    return organic.map((o) => ({
      title: String(o?.title ?? '').slice(0, 300),
      url: String(o?.link ?? ''),
      snippet: String(o?.snippet ?? '').slice(0, 1200),
      publishedDate: o?.date ?? undefined,
    }));
  }
}

/** Resolve the configured provider from env (default mock). */
export function resolveProvider(name?: string): WebSearchProvider {
  switch ((name ?? process.env.WEB_SEARCH_PROVIDER ?? 'mock').trim().toLowerCase()) {
    case 'qwen':
    case 'dashscope':
      return new QwenSearchProvider();
    case 'bocha':
      return new BochaSearchProvider();
    case 'tavily':
      return new TavilySearchProvider();
    case 'serper':
      return new SerperSearchProvider();
    default:
      return new MockSearchProvider();
  }
}
