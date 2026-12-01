import { BadGatewayException } from '@nestjs/common';
import type { GatewayHttpService } from './gateway-http.service';
import { isBailianSource, type ModelCapabilitySettings } from './model-capabilities';

export const DASHSCOPE_CATALOG_PAGE_SIZE = 100;
export const DASHSCOPE_CATALOG_MAX_PAGES = 4;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const TOTAL_TIMEOUT_MS = 20_000;
const MAX_TOKEN_LIMIT = 2_000_000;
const REGIONS = ['cn-beijing', 'ap-southeast-1', 'cn-hongkong', 'ap-northeast-1', 'eu-central-1', 'us-east-1'];
const LEGACY_HOSTS = new Set([
  'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com',
]);

export interface DashScopeTokenLimits {
  contextWindowTokens?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxReasoningTokens?: number;
  reasoningMaxInputTokens?: number;
  reasoningMaxOutputTokens?: number;
}

export interface DashScopeCatalogModel {
  id: string;
  /** Provider declarations only; never an inference or tool-round-trip result. */
  providerCapabilities: ModelCapabilitySettings & { maxInputTokens?: number };
  declaredMetadata: {
    evidence: 'provider-declared';
    features?: string[];
    capabilities?: string[];
    inputModalities?: string[];
    outputModalities?: string[];
    limits: DashScopeTokenLimits;
  };
}

export interface DashScopeCatalogPage {
  models: DashScopeCatalogModel[];
  entryCount: number;
  pageNumber?: number;
  pageSize?: number;
  total?: number;
}

export interface DashScopeCatalogResult {
  models: DashScopeCatalogModel[];
  pagesFetched: number;
  complete: boolean;
  total?: number;
}

/** Replace only a documented path on the already configured official origin.
 * A key's prefix does not identify its region, workspace, or subscription plan.
 */
export function dashScopeCatalogUrl(source: string, baseUrl: string): string | null {
  if (!isBailianSource(source)) return null;
  let url: URL;
  try { url = new URL(baseUrl); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname;
  const workspaceHost = REGIONS.some((region) =>
    new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.${region.replaceAll('-', '\\-')}\\.maas\\.aliyuncs\\.com$`).test(host),
  );
  if (!LEGACY_HOSTS.has(host) && !workspaceHost) return null;
  // These hosts have separate subscription/trial semantics. Do not probe them
  // as a pay-as-you-go model catalogue or move credentials to another host.
  if (/^(?:trial|token-plan|coding)\./.test(host)) return null;
  if (!['/compatible-mode/v1', '/api/v1', '/apps/anthropic', '/apps/anthropic/v1'].includes(url.pathname.replace(/\/+$/, ''))) return null;
  return `${url.origin}/api/v1/models`;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function strings(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > 100 || value.some((item) => typeof item !== 'string' || !item.trim() || item.length > 100)) return undefined;
  return [...new Set(value.map((item) => item.trim()))];
}

function positiveInteger(value: unknown, maximum = MAX_TOKEN_LIMIT): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= maximum ? value : undefined;
}

function minimumDefined(a?: number, b?: number): number | undefined {
  return a === undefined ? b : b === undefined ? a : Math.min(a, b);
}

export function parseDashScopeCatalogModel(value: unknown): DashScopeCatalogModel | null {
  const item = object(value);
  const id = item?.model;
  if (!item || typeof id !== 'string' || !id.trim() || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) return null;
  const features = strings(item.features);
  const capabilities = strings(item.capabilities);
  const modalities = object(item.inference_metadata);
  const inputModalities = strings(modalities?.request_modality);
  const outputModalities = strings(modalities?.response_modality);
  const info = object(item.model_info);
  const limits: DashScopeTokenLimits = {};
  for (const [target, key] of [
    ['contextWindowTokens', 'context_window'], ['maxInputTokens', 'max_input_tokens'],
    ['maxOutputTokens', 'max_output_tokens'], ['maxReasoningTokens', 'max_reasoning_tokens'],
    ['reasoningMaxInputTokens', 'reasoning_max_input_tokens'], ['reasoningMaxOutputTokens', 'reasoning_max_output_tokens'],
  ] as const) {
    const limit = positiveInteger(info?.[key]);
    if (limit !== undefined) limits[target] = limit;
  }
  const providerCapabilities: DashScopeCatalogModel['providerCapabilities'] = {};
  if (features) providerCapabilities.toolCalling = features.includes('function-calling');
  if (inputModalities) providerCapabilities.vision = inputModalities.some((modality) => modality.toLowerCase() === 'image');
  else if (capabilities) providerCapabilities.vision = capabilities.includes('VU');
  if (limits.contextWindowTokens !== undefined) providerCapabilities.contextWindowTokens = limits.contextWindowTokens;
  // The thinking default varies by model. Use the tighter declared mode limit
  // until the administrator supplies an explicit override for that model.
  const maxInput = minimumDefined(limits.maxInputTokens, limits.reasoningMaxInputTokens);
  const maxOutput = minimumDefined(limits.maxOutputTokens, limits.reasoningMaxOutputTokens);
  if (maxInput !== undefined) providerCapabilities.maxInputTokens = minimumDefined(maxInput, limits.contextWindowTokens);
  if (maxOutput !== undefined) providerCapabilities.maxOutputTokens = minimumDefined(maxOutput, limits.contextWindowTokens);
  return {
    id: id.trim(), providerCapabilities,
    declaredMetadata: { evidence: 'provider-declared', features, capabilities, inputModalities, outputModalities, limits },
  };
}

export function parseDashScopeCatalogPage(value: unknown): DashScopeCatalogPage {
  const payload = object(value);
  const output = object(payload?.output);
  if (!payload || payload.success === false || !output || !Array.isArray(output.models) || output.models.length > DASHSCOPE_CATALOG_PAGE_SIZE) {
    throw new BadGatewayException('Bailian catalogue returned an invalid model page');
  }
  const total = typeof output.total === 'number' && Number.isSafeInteger(output.total) && output.total >= 0 ? output.total : undefined;
  return {
    models: output.models.map(parseDashScopeCatalogModel).filter((model): model is DashScopeCatalogModel => model !== null),
    entryCount: output.models.length,
    pageNumber: positiveInteger(output.page_no, 1_000_000),
    pageSize: positiveInteger(output.page_size, DASHSCOPE_CATALOG_PAGE_SIZE),
    total,
  };
}

async function readPage(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new BadGatewayException(`Bailian catalogue returned HTTP ${response.status}`);
  }
  if (Number(response.headers.get('content-length')) > MAX_PAGE_BYTES) {
    await response.body?.cancel();
    throw new BadGatewayException('Bailian catalogue page exceeded the size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new BadGatewayException('Bailian catalogue returned an empty response');
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      received += next.value.byteLength;
      if (received > MAX_PAGE_BYTES) throw new BadGatewayException('Bailian catalogue page exceeded the size limit');
      chunks.push(next.value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new BadGatewayException('Bailian catalogue did not return valid JSON'); }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Read-only, same-origin enrichment. At most four GETs; never calls a model,
 * follows a next-page URL, tries other regions, or marks a model as verified.
 */
export async function fetchDashScopeCatalog(
  http: Pick<GatewayHttpService, 'request'>,
  options: { source: string; baseUrl: string; apiKey?: string; signal?: AbortSignal },
): Promise<DashScopeCatalogResult | null> {
  const endpoint = dashScopeCatalogUrl(options.source, options.baseUrl);
  if (!endpoint) return null;
  if (!options.apiKey?.trim() || /[\x00-\x20\x7f]/.test(options.apiKey)) throw new BadGatewayException('Bailian catalogue requires a valid configured API key');
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('Bailian catalogue request cancelled'));
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(new Error('Bailian catalogue request timed out')), TOTAL_TIMEOUT_MS);
  timer.unref();
  const models = new Map<string, DashScopeCatalogModel>();
  let total: number | undefined;
  try {
    for (let pageNumber = 1; pageNumber <= DASHSCOPE_CATALOG_MAX_PAGES; pageNumber++) {
      controller.signal.throwIfAborted();
      const response = await http.request(endpoint, {
        method: 'GET', headers: { authorization: `Bearer ${options.apiKey}`, accept: 'application/json' },
        query: { page_no: String(pageNumber), page_size: String(DASHSCOPE_CATALOG_PAGE_SIZE) },
        timeoutMs: Math.max(1, Math.min(15_000, deadline - Date.now())), signal: controller.signal,
      });
      const page = parseDashScopeCatalogPage(await readPage(response, controller.signal));
      if (page.pageNumber !== undefined && page.pageNumber !== pageNumber) throw new BadGatewayException('Bailian catalogue returned an unexpected page number');
      if (page.entryCount > (page.pageSize ?? DASHSCOPE_CATALOG_PAGE_SIZE)) throw new BadGatewayException('Bailian catalogue returned an oversized page');
      const previousCount = models.size;
      for (const model of page.models) models.set(model.id, model);
      if (pageNumber > 1 && page.entryCount > 0 && models.size === previousCount) throw new BadGatewayException('Bailian catalogue repeated a previous page');
      total = page.total ?? total;
      const pageSize = page.pageSize ?? DASHSCOPE_CATALOG_PAGE_SIZE;
      const hasMore = total !== undefined ? (pageNumber - 1) * pageSize + page.entryCount < total : page.entryCount === pageSize;
      // A short page with an advertised remaining total is not proof that the
      // catalogue is complete. Stop rather than skip an uncertain page range.
      if (!hasMore || page.entryCount < pageSize) return { models: [...models.values()], pagesFetched: pageNumber, complete: !hasMore, total };
    }
    return { models: [...models.values()], pagesFetched: DASHSCOPE_CATALOG_MAX_PAGES, complete: false, total };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
