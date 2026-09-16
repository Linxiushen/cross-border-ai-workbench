import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSearchService } from './web-search.service';
import { WebSearchProvider, WebSearchResult } from './web-search.types';
import { parseQwenResponse } from './web-search.providers';

/**
 * Pure-unit: no network. We inject fake providers to assert the honest defaults
 * (mock fabricates NOTHING) and that a configured provider produces grounding.
 */

class FakeProvider implements WebSearchProvider {
  readonly name = 'tavily' as const;
  constructor(private readonly results: WebSearchResult[], private readonly configured = true) {}
  isConfigured() {
    return this.configured;
  }
  async search() {
    return this.results;
  }
}

describe('WebSearchService — honest defaults', () => {
  const prev = process.env.WEB_SEARCH_PROVIDER;
  beforeEach(() => {
    delete process.env.WEB_SEARCH_PROVIDER;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.WEB_SEARCH_PROVIDER;
    else process.env.WEB_SEARCH_PROVIDER = prev;
  });

  it('defaults to mock and reports NOT configured', () => {
    const svc = new WebSearchService();
    expect(svc.isConfigured()).toBe(false);
    expect(svc.providerName()).toBe('mock');
  });

  it('mock returns zero results with source=unavailable (never fabricates)', async () => {
    const svc = new WebSearchService();
    const r = await svc.search('yoga mat');
    expect(r.results).toHaveLength(0);
    expect(r.provenance.source).toBe('unavailable');
  });

  it('groundingBlock returns null when not configured', async () => {
    const svc = new WebSearchService();
    expect(await svc.groundingBlock('yoga mat')).toBeNull();
  });

  it('empty query short-circuits to unavailable', async () => {
    const svc = new WebSearchService();
    const r = await svc.search('   ');
    expect(r.results).toHaveLength(0);
    expect(r.provenance.source).toBe('unavailable');
  });
});

describe('WebSearchService — configured provider', () => {
  it('returns live results with source=real and builds a grounding block', async () => {
    const svc = new WebSearchService();
    svc.setProvider(
      new FakeProvider([
        { title: 'Cork Yoga Mat Review', url: 'https://x.com/a', snippet: 'grippy even when sweaty' },
        { title: 'Best travel mats 2026', url: 'https://x.com/b', snippet: 'lightweight foldable options' },
      ]),
    );
    expect(svc.isConfigured()).toBe(true);
    const r = await svc.search('cork yoga mat');
    expect(r.results).toHaveLength(2);
    expect(r.provenance.source).toBe('real');

    const block = await svc.groundingBlock('cork yoga mat');
    expect(block).not.toBeNull();
    expect(block!.text).toContain('Cork Yoga Mat Review');
    expect(block!.text).toContain('grippy even when sweaty');
  });

  it('configured provider with zero results yields null grounding (no fabrication)', async () => {
    const svc = new WebSearchService();
    svc.setProvider(new FakeProvider([]));
    expect(await svc.groundingBlock('nonexistent product xyz')).toBeNull();
  });
});

describe('parseQwenResponse — DashScope enable_search shape (verified live)', () => {
  // Mirrors the real response captured from the DashScope native endpoint.
  const sample = {
    output: {
      choices: [{ message: { role: 'assistant', content: 'Top cork mats: Yoloha, Gurus, Heathyoga [1].' } }],
      search_info: {
        search_results: [
          { index: 1, site_name: '阿里巴巴国际交易市场', title: 'Cork Yoga Mats', url: 'https://www.alibaba.com/featured/cork-yoga-mats.html' },
          { index: 2, site_name: '无', title: 'WTI', url: 'https://us.amazon.com/live/influencer-20a38664' },
          { index: 3, site_name: '', title: 'Amazon Yoga Mats', url: 'https://www.amazon.com.au/b?node=5045087051' },
        ],
      },
    },
    usage: {},
    request_id: 'x',
  };

  it('surfaces the searched answer as the leading summary + real source links', () => {
    const r = parseQwenResponse(sample, 6);
    expect(r[0].title).toContain('联网检索摘要');
    expect(r[0].snippet).toContain('Yoloha');
    const urls = r.slice(1).map((x) => x.url);
    expect(urls).toContain('https://www.alibaba.com/featured/cork-yoga-mats.html');
    expect(urls).toContain('https://us.amazon.com/live/influencer-20a38664');
  });

  it('drops "无"/empty site_name and results without url', () => {
    const r = parseQwenResponse(sample, 6);
    const ali = r.find((x) => x.url.includes('alibaba'));
    expect(ali?.source).toBe('阿里巴巴国际交易市场');
    const amz = r.find((x) => x.url.includes('us.amazon'));
    expect(amz?.source).toBeUndefined(); // site_name '无' → undefined
  });

  it('returns empty when no answer and no results (never fabricates)', () => {
    expect(parseQwenResponse({ output: {} }, 6)).toHaveLength(0);
  });
});
