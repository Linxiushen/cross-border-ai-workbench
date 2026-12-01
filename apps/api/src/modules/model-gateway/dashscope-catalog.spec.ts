import { describe, expect, it, vi } from 'vitest';
import { effectiveModelCapabilities } from './model-capabilities';
import type { GatewayRequestInit } from './gateway-http.service';
import {
  DASHSCOPE_CATALOG_MAX_PAGES, dashScopeCatalogUrl, fetchDashScopeCatalog,
  parseDashScopeCatalogModel, parseDashScopeCatalogPage,
} from './dashscope-catalog';

const baseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const options = { source: 'dashscope', baseUrl, apiKey: 'test-only-key' };

function page(pageNumber: number, total: number, count = Math.min(100, Math.max(0, total - (pageNumber - 1) * 100))) {
  return { success: true, output: {
    page_no: pageNumber, page_size: 100, total,
    models: Array.from({ length: count }, (_, index) => ({ model: `alias-${(pageNumber - 1) * 100 + index}`, features: ['function-calling'] })),
  } };
}

describe('Bailian native catalogue endpoint', () => {
  it.each([
    ['dashscope', baseUrl, 'https://dashscope.aliyuncs.com/api/v1/models'],
    ['aliyun', 'https://workspace-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/', 'https://workspace-123.cn-beijing.maas.aliyuncs.com/api/v1/models'],
    ['bailian', 'https://ws.ap-southeast-1.maas.aliyuncs.com/apps/anthropic', 'https://ws.ap-southeast-1.maas.aliyuncs.com/api/v1/models'],
    ['DASHSCOPE', 'https://dashscope-intl.aliyuncs.com/api/v1', 'https://dashscope-intl.aliyuncs.com/api/v1/models'],
    ['dashscope', 'https://dashscope-us.aliyuncs.com/apps/anthropic/v1', 'https://dashscope-us.aliyuncs.com/api/v1/models'],
  ])('keeps the configured official origin for %s', (source, input, expected) => {
    expect(dashScopeCatalogUrl(source, input)).toBe(expected);
    expect(new URL(expected).origin).toBe(new URL(input).origin);
  });

  it.each([
    ['custom', baseUrl],
    ['dashscope', 'http://dashscope.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', 'https://dashscope.aliyuncs.com:444/compatible-mode/v1'],
    ['dashscope', 'https://user:secret@dashscope.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', `${baseUrl}?api_key=test`], ['dashscope', `${baseUrl}#fragment`],
    ['dashscope', 'https://dashscope.aliyuncs.com/other-proxy/compatible-mode/v1'],
    ['dashscope', 'https://coding.dashscope.aliyuncs.com/v1'],
    ['dashscope', 'https://coding-intl.dashscope.aliyuncs.com/v1'],
    ['dashscope', 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', 'https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', 'https://dashscope.aliyuncs.com.example.org/compatible-mode/v1'],
    ['dashscope', 'https://ws.unknown.maas.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', 'https://a.b.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'],
    ['dashscope', 'https://localhost/compatible-mode/v1'], ['dashscope', 'invalid'],
  ])('does not guess a catalogue endpoint for %s %s', (source, input) => {
    expect(dashScopeCatalogUrl(source, input)).toBeNull();
  });
});

describe('Bailian provider-declared metadata', () => {
  it('parses the observed native shape and preserves total window versus separate mode limits', () => {
    const model = parseDashScopeCatalogModel({
      model: 'qwen3.8-max', features: ['cache', 'function-calling', 'structured-outputs'], capabilities: ['Reasoning', 'VU', 'TG'],
      inference_metadata: { request_modality: ['Image', 'Text', 'Video'], response_modality: ['Text'] },
      model_info: { context_window: 1_000_000, max_input_tokens: 991_808, max_output_tokens: 131_072,
        max_reasoning_tokens: 262_144, reasoning_max_input_tokens: 983_616, reasoning_max_output_tokens: 65_536 },
      toolProbe: { status: 'passed', testedAt: new Date().toISOString() },
    });
    expect(model).toMatchObject({
      id: 'qwen3.8-max', providerCapabilities: { toolCalling: true, vision: true, contextWindowTokens: 1_000_000, maxInputTokens: 983_616, maxOutputTokens: 65_536 },
      declaredMetadata: { evidence: 'provider-declared', inputModalities: ['Image', 'Text', 'Video'], outputModalities: ['Text'],
        limits: { contextWindowTokens: 1_000_000, maxInputTokens: 991_808, maxOutputTokens: 131_072, maxReasoningTokens: 262_144, reasoningMaxInputTokens: 983_616, reasoningMaxOutputTokens: 65_536 } },
    });
    expect(model).not.toHaveProperty('toolProbe');
    expect(effectiveModelCapabilities(model!)).toMatchObject({ toolCalling: true, toolCallingVerified: false, toolProbeStatus: 'untested' });
    expect(model?.providerCapabilities).not.toHaveProperty('enableThinking');
    expect(model?.providerCapabilities).not.toHaveProperty('reasoningEffort');
  });

  it('distinguishes authoritative empty metadata from absent metadata without guessing by model name', () => {
    expect(parseDashScopeCatalogModel({ model: 'tool-vision-128k-name' })?.providerCapabilities).toEqual({});
    expect(parseDashScopeCatalogModel({ model: 'alias', features: [], inference_metadata: { request_modality: ['Text'] } })?.providerCapabilities).toEqual({ toolCalling: false, vision: false });
    expect(parseDashScopeCatalogModel({ model: 'alias', capabilities: ['VU'] })?.providerCapabilities).toEqual({ vision: true });
    expect(parseDashScopeCatalogModel({ model: 'alias', features: ['function-calling', 7], inference_metadata: { request_modality: 'Image' } })?.providerCapabilities).toEqual({});
  });

  it('ignores unsafe limits and bounds accepted input and output by the declared window', () => {
    expect(parseDashScopeCatalogModel({ model: 'alias', model_info: { context_window: 4096, max_input_tokens: 8192, max_output_tokens: 8192 } })?.providerCapabilities).toEqual({ contextWindowTokens: 4096, maxInputTokens: 4096, maxOutputTokens: 4096 });
    expect(parseDashScopeCatalogModel({ model: 'alias', model_info: { context_window: '128000', max_input_tokens: -1, max_output_tokens: 2_000_001, max_reasoning_tokens: 1.5, reasoning_max_input_tokens: null } })?.declaredMetadata.limits).toEqual({});
    for (const item of [null, {}, { id: 'alias' }, { model: '' }, { model: 'bad\nmodel' }, { model: 'x'.repeat(201) }]) expect(parseDashScopeCatalogModel(item)).toBeNull();
  });

  it('requires the native envelope and rejects oversized pages and provider errors', () => {
    expect(parseDashScopeCatalogPage(page(1, 373, 10))).toMatchObject({ pageNumber: 1, pageSize: 100, total: 373, entryCount: 10 });
    for (const payload of [{ data: [] }, { success: false, output: { models: [] } }, { output: { models: {} } }, page(1, 101, 101)]) {
      expect(() => parseDashScopeCatalogPage(payload)).toThrow('invalid model page');
    }
  });
});

describe('bounded read-only Bailian catalogue fetch', () => {
  it('reads all 373 entries in four same-origin GETs without generation or verification', async () => {
    const request = vi.fn(async (_url: string, init: GatewayRequestInit = {}) => Response.json(page(Number((init.query as Record<string, string>).page_no), 373)));
    const result = await fetchDashScopeCatalog({ request }, options);
    expect(result).toMatchObject({ pagesFetched: 4, complete: true, total: 373 });
    expect(result?.models).toHaveLength(373);
    for (const [url, init] of request.mock.calls) {
      expect(url).toBe('https://dashscope.aliyuncs.com/api/v1/models');
      expect(init).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer test-only-key' }, query: { page_size: '100' } });
      expect(init).not.toHaveProperty('body');
      expect(init?.timeoutMs).toBeLessThanOrEqual(15_000);
    }
    expect(result?.models.some((model) => 'toolProbe' in model)).toBe(false);
  });

  it('stops after at most four pages even if the provider advertises many more models', async () => {
    const request = vi.fn(async (_url: string, init: GatewayRequestInit = {}) => Response.json(page(Number((init.query as Record<string, string>).page_no), 50_000)));
    const result = await fetchDashScopeCatalog({ request }, options);
    expect(request).toHaveBeenCalledTimes(DASHSCOPE_CATALOG_MAX_PAGES);
    expect(result).toMatchObject({ pagesFetched: 4, complete: false, total: 50_000 });
    expect(result?.models).toHaveLength(400);
  });

  it.each([
    [373, 10, false], [373, 0, false], [10, 10, true], [0, 0, true],
  ])('uses the advertised total when a page is short: total=%i, count=%i', async (total, count, complete) => {
    const request = vi.fn(async () => Response.json(page(1, total, count)));
    expect(await fetchDashScopeCatalog({ request }, options)).toMatchObject({ pagesFetched: 1, complete, total });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('never follows a provider next URL or treats it as permission to send credentials elsewhere', async () => {
    const request = vi.fn(async (_url: string, _init?: GatewayRequestInit) => Response.json({ ...page(1, 1), next: 'https://example.org/steal', next_page: 'https://example.org/steal' }));
    await fetchDashScopeCatalog({ request }, options);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe('https://dashscope.aliyuncs.com/api/v1/models');
  });

  it('does not make requests for ineligible hosts, missing keys, or cancelled requests', async () => {
    const request = vi.fn();
    expect(await fetchDashScopeCatalog({ request }, { ...options, source: 'custom' })).toBeNull();
    await expect(fetchDashScopeCatalog({ request }, { ...options, apiKey: undefined })).rejects.toThrow('valid configured API key');
    await expect(fetchDashScopeCatalog({ request }, { ...options, apiKey: 'key\nheader' })).rejects.toThrow('valid configured API key');
    const controller = new AbortController();
    controller.abort();
    await expect(fetchDashScopeCatalog({ request }, { ...options, signal: controller.signal })).rejects.toThrow('cancelled');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects repeated/wrong pages and stops on errors instead of trying another region', async () => {
    const repeated = vi.fn(async (_url: string, init: GatewayRequestInit = {}) => Response.json({ ...page(1, 300), output: { ...page(1, 300).output, page_no: Number((init.query as Record<string, string>).page_no) } }));
    await expect(fetchDashScopeCatalog({ request: repeated }, options)).rejects.toThrow('repeated a previous page');
    expect(repeated).toHaveBeenCalledTimes(2);
    const wrongPage = vi.fn(async () => Response.json(page(9, 1000)));
    await expect(fetchDashScopeCatalog({ request: wrongPage }, options)).rejects.toThrow('unexpected page number');
    const unauthorized = vi.fn(async () => new Response('secret-provider-error-and-key', { status: 401 }));
    await expect(fetchDashScopeCatalog({ request: unauthorized }, options)).rejects.toThrow('HTTP 401');
    expect(unauthorized).toHaveBeenCalledTimes(1);
    const redirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://example.org/steal' } }));
    await expect(fetchDashScopeCatalog({ request: redirect }, options)).rejects.toThrow('HTTP 302');
    expect(redirect).toHaveBeenCalledTimes(1);
  });

  it('caps response bytes before parsing and rejects invalid JSON without echoing it', async () => {
    const oversized = vi.fn(async () => new Response('x', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }));
    await expect(fetchDashScopeCatalog({ request: oversized }, options)).rejects.toThrow('size limit');
    const streamed = vi.fn(async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)));
    await expect(fetchDashScopeCatalog({ request: streamed }, options)).rejects.toThrow('size limit');
    const invalid = vi.fn(async () => new Response('private-key-provider-diagnostics'));
    await expect(fetchDashScopeCatalog({ request: invalid }, options)).rejects.toThrow('did not return valid JSON');
  });

  it('aborts outstanding catalogue transport after the total twenty-second budget', async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn((_url: string, init: GatewayRequestInit = {}) => new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      const pending = fetchDashScopeCatalog({ request }, options);
      const assertion = expect(pending).rejects.toThrow('catalogue request timed out');
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
