import type {
  AuthResponse,
  CreateImageJobRequest,
  CreateImageJobResponse,
  ImageJobDetail,
} from '@linkfox/shared';
import { createAgentDeltaBatcher, createSseParser, type AgentStreamEvent } from './agent-stream';

const API_BASE = '/api/v1';
// SSE 流式专用 base：dev 下绕过 Next 的 rewrite 代理直连后端，否则 Next dev 代理会把
// text/event-stream 缓冲成一坨再转发 → 前端看着"一下子全出来"而不是逐字流式。
// dev 后端 CORS 是 origin:true，直连安全；生产仍走相对路径(经反代/Caddy，本就能流式)。
const STREAM_BASE =
  process.env.NODE_ENV !== 'production'
    ? `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/v1`
    : API_BASE;
const ACCESS_KEY = 'neptune.access_token';
const REFRESH_KEY = 'neptune.refresh_token';
export const AUTH_CHANGE_EVENT = 'neptune:auth-change';
const API_REQUEST_TIMEOUT_MS = 5 * 60_000;
const AUTH_REFRESH_TIMEOUT_MS = 15_000;
const AGENT_STREAM_IDLE_TIMEOUT_MS = 60_000;

function timeoutError(message: string) {
  const error = new Error(message);
  error.name = 'TimeoutError';
  return error;
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

function waitForSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

function createTimedSignal(parent: AbortSignal | null | undefined, timeoutMs: number, message: string) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forwardAbort = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    controller.abort(parent ? abortReason(parent) : undefined);
  };
  if (parent?.aborted) forwardAbort();
  else {
    parent?.addEventListener('abort', forwardAbort, { once: true });
    timer = setTimeout(() => {
      timer = undefined;
      controller.abort(timeoutError(message));
    }, timeoutMs);
  }
  return {
    signal: controller.signal,
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      parent?.removeEventListener('abort', forwardAbort);
    },
  };
}

function cancelResponseBody(response?: Response) {
  if (!response?.body) return;
  try { void response.body.cancel().catch(() => {}); } catch { /* body may already be locked or closed */ }
}

function fetchWithSignal(input: Parameters<typeof fetch>[0], init: RequestInit, signal: AbortSignal): Promise<Response> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  const pending = fetch(input, { ...init, signal });
  // A mocked/non-compliant fetch may resolve after abort. Release that late body too.
  void pending.then((response) => {
    if (signal.aborted) cancelResponseBody(response);
  }, () => {});
  return waitForSignal(pending, signal);
}

export function setToken(access: string | null, refresh?: string | null) {
  if (typeof window === 'undefined') return;
  const previousAccess = localStorage.getItem(ACCESS_KEY);
  if (access) localStorage.setItem(ACCESS_KEY, access);
  else localStorage.removeItem(ACCESS_KEY);
  if (refresh !== undefined) {
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
    else localStorage.removeItem(REFRESH_KEY);
  }
  if (previousAccess !== (access || null) && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(AUTH_CHANGE_EVENT));
  }
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(ACCESS_KEY);
}

function getRefresh(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(REFRESH_KEY);
}

export class ApiError extends Error {
  status: number;
  detail?: string;
  errors?: string[];
  traceId?: string;
  constructor(status: number, body: any) {
    const title = body?.title ?? `HTTP ${status}`;
    const detail = body?.detail ?? '';
    super(detail ? `${title}: ${detail}` : title);
    this.status = status;
    this.detail = detail;
    this.errors = body?.errors;
    this.traceId = body?.traceId;
  }
}

let refreshPromise: Promise<string | null> | null = null;

class AuthRefreshUnavailableError extends Error {
  constructor(message = '登录状态暂时无法刷新，请稍后重试。') {
    super(message);
    this.name = 'AuthRefreshUnavailableError';
  }
}

async function tryRefresh(callerSignal?: AbortSignal | null): Promise<string | null> {
  if (callerSignal?.aborted) throw abortReason(callerSignal);
  const refresh = getRefresh();
  if (!refresh) return null;
  if (!refreshPromise) refreshPromise = (async () => {
    const deadline = createTimedSignal(undefined, AUTH_REFRESH_TIMEOUT_MS, '登录状态刷新超时');
    let response: Response | undefined;
    try {
      response = await fetchWithSignal(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: refresh }),
      }, deadline.signal);
      if (response.status === 401 || response.status === 403) {
        cancelResponseBody(response);
        return null;
      }
      if (!response.ok) {
        cancelResponseBody(response);
        throw new AuthRefreshUnavailableError();
      }
      const data = await waitForSignal(response.json(), deadline.signal);
      if (typeof data?.accessToken !== 'string' || !data.accessToken) throw new AuthRefreshUnavailableError();
      setToken(data.accessToken, data.refreshToken);
      return data.accessToken as string;
    } catch (error) {
      cancelResponseBody(response);
      if (error instanceof AuthRefreshUnavailableError) throw error;
      if (deadline.signal.aborted && (deadline.signal.reason as { name?: string } | undefined)?.name === 'TimeoutError') {
        throw new AuthRefreshUnavailableError('登录状态刷新超时，请稍后重试。');
      }
      throw new AuthRefreshUnavailableError();
    } finally {
      deadline.dispose();
      refreshPromise = null;
    }
  })();
  return waitForSignal(refreshPromise, callerSignal);
}

export async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const deadline = createTimedSignal(init.signal, API_REQUEST_TIMEOUT_MS, '请求超时，请稍后重试。');
  try {
    const token = getToken();
    const res = await fetchWithSignal(`${API_BASE}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }, deadline.signal);
    if (res.status === 401 && retry) {
      cancelResponseBody(res);
      const newToken = await tryRefresh(deadline.signal);
      deadline.signal.throwIfAborted();
      if (newToken) return await request<T>(path, { ...init, signal: deadline.signal }, false);
      setToken(null, null);
    }
    if (!res.ok) {
      let body: any = null;
      try { body = await waitForSignal(res.json(), deadline.signal); }
      catch {
        if (deadline.signal.aborted) throw abortReason(deadline.signal);
      }
      throw new ApiError(res.status, body);
    }
    return await waitForSignal(res.json() as Promise<T>, deadline.signal);
  } finally {
    deadline.dispose();
  }
}

export interface UploadIntent {
  assetId: string;
  uploadUrl: string;
  publicUrl: string;
  expiresIn: number;
  headers: Record<string, string>;
}

export interface AgentTool {
  name: string;
  description: string;
  avgDurationSec?: number;
  input_schema: any;
}

export const api = {
  register: (email: string, password: string, displayName?: string) =>
    request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    }),

  login: (email: string, password: string) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  me: () => request<{ userId: string; tenantId: string; email: string; isAdmin?: boolean }>('/auth/me'),

  balance: () => request<{ credits: number }>('/billing/balance'),

  createJob: (body: CreateImageJobRequest) =>
    request<CreateImageJobResponse>('/image/jobs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getJob: (id: string) => request<ImageJobDetail>(`/image/jobs/${id}`),

  listJobs: () => request<ImageJobDetail[]>('/image/jobs'),

  presignUpload: (filename: string, mimeType: string, sizeBytes: number) =>
    request<UploadIntent>('/assets/upload-url', {
      method: 'POST',
      body: JSON.stringify({ filename, mimeType, sizeBytes }),
    }),

  confirmUpload: (assetId: string) =>
    request<{ id: string; cdnUrl: string; sizeBytes: number; mimeType: string }>('/assets/confirm', {
      method: 'POST',
      body: JSON.stringify({ assetId }),
    }),

  listTools: () => request<{ tools: AgentTool[] }>('/agent/tools'),

  listConversations: (signal?: AbortSignal) => request<Array<{ id: string; title: string; lastMessageAt: string | null }>>('/agent/conversations', { signal }),

  deleteConversation: (id: string) =>
    request<{ deleted: boolean }>(`/agent/conversations/${id}`, { method: 'DELETE' }),

  listMemories: (category?: string) =>
    request<Array<{ id: string; key: string; value: string; category: string; updatedAt: string }>>(
      `/memory${category ? `?category=${category}` : ''}`,
    ),

  saveMemory: (key: string, value: string, category?: string) =>
    request<any>('/memory', { method: 'POST', body: JSON.stringify({ key, value, category }) }),

  deleteMemory: (id: string) =>
    request<{ deleted: boolean }>(`/memory/${id}`, { method: 'DELETE' }),

  // Memory consolidation (Haiku auto-extract from recent conversations)
  consolidateMemoryPreview: () =>
    request<{ extracted: Array<{ key: string; value: string; category: string; confidence: number; alreadyExists: boolean }> }>(
      '/memory/consolidate/preview',
      { method: 'POST' },
    ),
  consolidateMemoryApply: (picks: Array<{ key: string; value: string; category: string; confidence: number }>) =>
    request<{ added: number; skipped: number }>('/memory/consolidate/apply', {
      method: 'POST',
      body: JSON.stringify({ picks }),
    }),
  consolidateMemoryShouldSuggest: () =>
    request<{ shouldSuggest: boolean }>('/memory/consolidate/should-suggest'),
  listMemoryBlacklist: () =>
    request<Array<{ tenantId: string; userId: string; key: string; reason: string | null; createdAt: string }>>(
      '/memory/blacklist',
    ),
  addMemoryBlacklist: (key: string, reason?: string) =>
    request<any>('/memory/blacklist', { method: 'POST', body: JSON.stringify({ key, reason }) }),
  removeMemoryBlacklist: (key: string) =>
    request<{ unblocked: boolean }>(`/memory/blacklist/${encodeURIComponent(key)}`, { method: 'DELETE' }),

  listAudit: (cursor?: string) =>
    request<{
      items: Array<{ id: string; action: string; status: number; resource?: string; ip?: string; createdAt: string; metadata?: any }>;
      nextCursor: string | null;
    }>(`/audit${cursor ? `?cursor=${cursor}` : ''}`),

  getQuota: () =>
    request<{
      plan: string;
      daily: { spent: number; cap: number; remaining: number };
      monthly: { spent: number; cap: number; remaining: number };
    }>('/billing/quota'),

  listCatalog: () =>
    request<{ items: Array<{ id: string; kind: string; label: string; amountUsdCents: number; amountCnyFen: number; credits: number; description: string }> }>(
      '/payment/catalog',
    ),

  checkout: (catalogId: string, provider: 'stripe' | 'wechat' | 'alipay') =>
    request<{ orderId: string; checkoutUrl?: string; qrCodeUrl?: string; provider: string; note?: string }>(
      '/payment/checkout',
      { method: 'POST', body: JSON.stringify({ catalogId, provider }) },
    ),

  listOrders: () =>
    request<Array<{ id: string; provider: string; kind: string; amountCents: number; currency: string; creditsAdded: number; status: string; createdAt: string; paidAt: string | null }>>(
      '/payment/orders',
    ),

  devSimulatePaid: (orderId: string) =>
    request<{ simulated: boolean }>(`/payment/orders/${orderId}/dev-simulate-paid`, { method: 'POST' }),

  // Analytics
  analyticsSummary: () =>
    request<{ balance: number; jobs7d: number; jobs30d: number; lifetimeRevenue: number; lifetimeOrders: number }>('/analytics/summary'),
  analyticsAgentTrend: (days = 14) =>
    request<Array<{ day: string; jobs: number; credits: number }>>(`/analytics/agent-trend?days=${days}`),
  analyticsFeatures: (days = 30) =>
    request<Array<{ feature: string; count: number }>>(`/analytics/feature-breakdown?days=${days}`),
  analyticsLatency: (days = 14) =>
    request<Array<{ feature: string; avg_ms: number; p95_ms: number; n: number }>>(`/analytics/feature-latency?days=${days}`),
  analyticsRevenue: (days = 30) =>
    request<Array<{ day: string; revenue: number; orders: number }>>(`/analytics/revenue-trend?days=${days}`),

  // Onboarding
  onboardingProgress: () =>
    request<{
      percent: number;
      steps: Array<{ id: string; title: string; description: string; done: boolean; cta?: { label: string; href: string } }>;
    }>('/onboarding/progress'),
  onboardingState: () =>
    request<{ currentStep: number; isComplete: boolean; progressPercent: number; totalSteps: number }>(
      '/onboarding/state',
    ),
  onboardingChecklist: () =>
    request<{
      items: Array<{ step: number; id: string; title: string; description: string; done: boolean; cta: { label: string; href: string } }>;
      doneCount: number;
      totalSteps: number;
      progressPercent: number;
      isComplete: boolean;
    }>('/onboarding/checklist'),
  onboardingAdvance: (step: number) =>
    request<any>('/onboarding/advance', { method: 'POST', body: JSON.stringify({ step }) }),
  onboardingComplete: () => request<any>('/onboarding/complete', { method: 'POST' }),

  // TikTok
  tiktokProducts: (region = 'US') => request<any>(`/tiktok/products?region=${region}`),
  tiktokOrders: (region = 'US') => request<any>(`/tiktok/orders?region=${region}`),

  // Conversation forking
  forkConversation: (conversationId: string, atMessageId: string, title?: string) =>
    request<{ id: string; messageCount: number }>(
      `/agent/conversations/${conversationId}/fork`,
      { method: 'POST', body: JSON.stringify({ atMessageId, title }) },
    ),
  listForks: (conversationId: string, signal?: AbortSignal) =>
    request<Array<{ id: string; title: string | null; forkedAtMessageId: string | null; createdAt: string; lastMessageAt: string | null }>>(
      `/agent/conversations/${conversationId}/forks`,
      { signal },
    ),

  // Feature flags
  evaluateFlags: (keys: string[], context?: Record<string, any>) =>
    request<Record<string, { enabled: boolean; variant: string; reason: string; flagKey: string }>>(
      '/flags/evaluate',
      { method: 'POST', body: JSON.stringify({ keys, context }) },
    ),

  // Admin — router cost / budgets
  adminDailyCost: (days = 30, tenantId?: string) =>
    request<{ days: number; tenantId: string | null; series: Array<{
      day: string;
      actualUsd: { haiku: number; sonnet: number; opus: number };
      baselineOpusUsd: number;
      totalActualUsd: number;
      totalSavedUsd: number;
      calls: { haiku: number; sonnet: number; opus: number };
    }> }>(
      `/admin/router/daily-cost?days=${days}${tenantId ? `&tenantId=${tenantId}` : ''}`,
    ),
  adminSavingsReport: (days = 30) =>
    request<{ days: number; byTier: any[]; totals: any }>(`/admin/router/savings?days=${days}`),
  adminBreakdown: (dimension: 'user' | 'model' | 'tenant', days = 7, limit = 50) =>
    request<{ rows: any[] }>(`/admin/router/breakdown?dimension=${dimension}&days=${days}&limit=${limit}`),
  adminListBudgets: () =>
    request<Array<{ tenantId: string; softCapUsd: number; hardCapUsd: number | null; notifyEmail: string | null; monthSpentUsd: number; updatedAt: string }>>(
      '/admin/router/budgets',
    ),
  adminSetBudget: (body: { tenantId: string; softCapUsd: number; hardCapUsd?: number | null; notifyEmail?: string | null }) =>
    request<any>('/admin/router/budgets', { method: 'POST', body: JSON.stringify(body) }),
  adminDeleteBudget: (tenantId: string) =>
    request<{ deleted: boolean }>(`/admin/router/budgets/${tenantId}`, { method: 'DELETE' }),
  adminRecommendBudget: (tenantId: string, windowDays = 90) =>
    request<{
      tenantId: string;
      windowDays: number;
      sampleDays: number;
      avgDailyUsd: number;
      p75DailyUsd: number;
      projectedMonthlyUsd: number;
      softCapUsd: number;
      hardCapUsd: number;
      confidence: 'low' | 'medium' | 'high';
    }>(`/admin/router/budgets/${tenantId}/recommend?windowDays=${windowDays}`),

  // Admin — alert history
  adminAlertHistory: (limit = 100, severity?: string) =>
    request<Array<{ id: string; dedupeKey: string; severity: string; title: string; body: string; sent: boolean; deduped: boolean; sinks: string[]; createdAt: string }>>(
      `/admin/alerts/history?limit=${limit}${severity ? `&severity=${severity}` : ''}`,
    ),
  adminAlertNoisiest: (days = 7, limit = 20) =>
    request<{ days: number; items: Array<{ dedupeKey: string; severity: string; total: number; deduped: number; delivered: number }> }>(
      `/admin/alerts/noisiest?days=${days}&limit=${limit}`,
    ),
  adminAlertTest: (severity: 'info' | 'warning' | 'critical' = 'info') =>
    request<any>('/admin/alerts/test', { method: 'POST', body: JSON.stringify({ severity }) }),
  adminAlertRedeliver: (id: string) =>
    request<{ sent: boolean; reason?: string }>(`/admin/alerts/${id}/redeliver`, { method: 'POST' }),
  adminAlertSilences: () =>
    request<Array<{ dedupeKey: string; reason: string | null; silencedBy: string | null; createdAt: string; expiresAt: string }>>(
      '/admin/alerts/silences',
    ),
  adminAlertSilence: (body: { dedupeKey: string; durationMinutes?: number; reason?: string }) =>
    request<any>('/admin/alerts/silence', { method: 'POST', body: JSON.stringify(body) }),
  adminAlertUnsilence: (dedupeKey: string) =>
    request<{ unsilenced: boolean }>(`/admin/alerts/silence/${encodeURIComponent(dedupeKey)}`, { method: 'DELETE' }),

  // Admin — agent approval queue
  adminApprovalsPending: () =>
    request<Array<{
      id: string;
      tenantId: string;
      userId: string;
      conversationId: string;
      toolName: string;
      toolUseId: string;
      input: any;
      reason: string | null;
      createdAt: string;
      expiresAt: string;
    }>>('/admin/agent/approvals/pending'),
  adminApprovalsBatch: (ids: string[], status: 'approved' | 'rejected', note?: string) =>
    request<Array<{ id: string; ok: boolean; error?: string }>>('/admin/agent/approvals/batch', {
      method: 'POST',
      body: JSON.stringify({ ids, status, note }),
    }),

  // Admin — tool chain stats
  adminToolChainReport: (limit = 50) =>
    request<Array<{ prevTool: string; nextTool: string; count: number; lastSeenAt: string }>>(
      `/admin/agent/tool-chain/report?limit=${limit}`,
    ),
  adminToolChainInvalidate: () =>
    request<{ ok: boolean }>('/admin/agent/tool-chain/invalidate', { method: 'POST' }),

  adminPlanStepP95: (days = 7) =>
    request<{
      windowDays: number;
      byTool: Array<{ toolName: string; count: number; p50Ms: number; p95Ms: number; p99Ms: number; maxMs: number; avgMs: number }>;
    }>(`/admin/agent/plan-step/p95?days=${days}`),

  adminPlanStepSeries: (days = 30, tool?: string) =>
    request<Array<{ day: string; toolName: string; p50Ms: number; p95Ms: number; p99Ms: number; count: number }>>(
      `/admin/agent/plan-step/series?days=${days}${tool ? `&tool=${encodeURIComponent(tool)}` : ''}`,
    ),

  adminToolPrunerStats: () =>
    request<{
      enabled: boolean;
      cachedTools: number;
      calls: number;
      pruned: number;
      fallbacks: number;
      inputTokensSaved: number;
      inputTokensWouldHaveBeen: number;
      savedPct: number;
      byTool: Array<{ name: string; kept: number; dropped: number; dropRate: number }>;
      ab: { control: number; pruned: number; no_flag: number };
      coldStart: { threshold: number; skips: number };
      unusedAlerts: {
        threshold: number;
        graceDays: number;
        tools: Array<{ name: string; alertedAt: string; ageHours: number; graceRemainingHours: number; status: 'in_grace' | 'confirmed_unused' }>;
      };
    }>('/admin/agent/tool-pruner/stats'),

  // ─── 品类调研 Agent(采集→合并→富化→分析 四阶段流水线)───
  crListProjects: () => request<CrProject[]>('/category-research/projects'),

  crCreateProject: (body: CrCreateProjectInput) =>
    request<CrProject>('/category-research/projects', { method: 'POST', body: JSON.stringify(body) }),

  crGetProject: (id: string) => request<CrProjectDetail>(`/category-research/projects/${id}`),

  crIngest: (id: string) =>
    request<{ started: boolean; reason?: string }>(`/category-research/projects/${id}/ingest`, { method: 'POST' }),

  crAddSnapshots: (id: string, rows: any[], source?: string) =>
    request<{ inserted: number }>(`/category-research/projects/${id}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ rows, source }),
    }),

  crMerge: (id: string) =>
    request<{ records: number }>(`/category-research/projects/${id}/merge`, { method: 'POST' }),

  crEnrich: (id: string, body: { concurrency?: number; batchSize?: number } = {}) =>
    request<{ started: boolean; reason?: string; pending?: number }>(`/category-research/projects/${id}/enrich`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  crAnalyze: (id: string) =>
    request<{ reportId: string }>(`/category-research/projects/${id}/analyze`, { method: 'POST' }),

  crReport: (id: string) => request<CrReport>(`/category-research/projects/${id}/report`),

  crRecords: (id: string, needsReview?: boolean) =>
    request<CrRecord[]>(
      `/category-research/projects/${id}/records${needsReview != null ? `?needsReview=${needsReview ? '1' : '0'}` : ''}`,
    ),

  crExportCsv: async (id: string): Promise<Blob> => {
    const token = getToken();
    const res = await fetch(`${API_BASE}/category-research/projects/${id}/export.csv`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
    return res.blob();
  },

  // ─── 外部 MCP server 连接（MCP 客户端）───
  mcpServersList: (signal?: AbortSignal) => request<McpServer[]>('/mcp-client/servers', { signal }),
  mcpCatalog: (signal?: AbortSignal) => request<McpPreset[]>('/mcp-client/catalog', { signal }),
  mcpServersCreate: (body: McpServerInput) =>
    request<McpServer>('/mcp-client/servers', { method: 'POST', body: JSON.stringify(body) }),
  mcpServersUpdate: (id: string, body: Partial<McpServerInput>) =>
    request<McpServer>(`/mcp-client/servers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  mcpServersDelete: (id: string) =>
    request<{ deleted: boolean }>(`/mcp-client/servers/${id}`, { method: 'DELETE' }),
  mcpServersTest: (id: string) =>
    request<{ ok: boolean; toolCount: number; error?: string; serverInfo?: any; tools?: Array<{ name: string; description?: string }> }>(
      `/mcp-client/servers/${id}/test`,
      { method: 'POST' },
    ),

  // ─── SSH 主机（Agent 的 ssh_run 工具用）───
  sshHostsList: () => request<SshHost[]>('/ssh/hosts'),
  sshHostsCreate: (body: SshHostInput) => request<SshHost>('/ssh/hosts', { method: 'POST', body: JSON.stringify(body) }),
  sshHostsUpdate: (id: string, body: Partial<SshHostInput>) =>
    request<SshHost>(`/ssh/hosts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  sshHostsDelete: (id: string) => request<{ deleted: boolean }>(`/ssh/hosts/${id}`, { method: 'DELETE' }),
  sshHostsTest: (id: string) => request<{ ok: boolean; error?: string }>(`/ssh/hosts/${id}/test`, { method: 'POST' }),

  // ─── Skills 库 ───
  skillsList: (signal?: AbortSignal) => request<SkillSummary[]>('/skills', { signal }),
  skillGet: (key: string, signal?: AbortSignal) => request<SkillSummary>(`/skills/${encodeURIComponent(key)}`, { signal }),
  skillRun: (key: string, input: string, options: { connectionId?: string; modelId?: string; profileId?: string } = {}, signal?: AbortSignal) =>
    request<SkillRunResult>(`/skills/${encodeURIComponent(key)}/run`, { method: 'POST', body: JSON.stringify({ input, ...options }), signal }),
};

export interface SkillSummary {
  key: string;
  name: string;
  description: string;
  category: string;
  categoryKey: string;
  icon: string;
  status: 'reserved' | 'active';
  inputHint: string;
  hasTools: boolean;
  instructions?: string;
  tools?: string[];
  sourceUrl?: string;
  license?: string;
  requirements?: string[];
}
export interface SkillRunResult {
  ran: boolean;
  reserved?: boolean;
  message?: string;
  output?: string;
  model?: string;
  toolCalls?: number;
  durationMs?: number;
  creditsCharged?: number;
  conversationId?: string;
  warnings?: string[];
}

export interface SshHostInput {
  alias: string;
  host: string;
  port?: number;
  username: string;
  authType: 'password' | 'key';
  secret?: string;
  passphrase?: string;
  enabled?: boolean;
}
export interface SshHost {
  id: string;
  alias: string;
  host: string;
  port: number;
  username: string;
  authType: string;
  enabled: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpServerInput {
  name: string;
  url: string;
  transport?: string;
  authHeader?: string;
  enabled?: boolean;
}
export interface McpPreset {
  id: string;
  name: string;
  description: string;
  url: string;
  transport: 'streamable_http';
  auth: { kind: 'none' | 'bearer'; required: boolean };
  documentationUrl: string;
  verifiedAt: string;
  verification: 'documentation_only';
}
export interface McpServer {
  id: string;
  name: string;
  url: string;
  transport: string;
  hasAuthHeader: boolean;
  enabled: boolean;
  status: string; // unknown | connected | error
  lastError: string | null;
  toolCount: number;
  tools: Array<{ name: string; description?: string; inputSchema?: any; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean } }> | null;
  serverInfo: { name?: string; version?: string; protocolVersion?: string } | null;
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ─── 品类调研类型 ───
export interface CrCreateProjectInput {
  name: string;
  category: string;
  marketplace?: string;
  tagSchema?: string;
  monthsBack?: number;
  topN?: number;
  minMonthlyRevenue?: number;
}

export interface CrProject {
  id: string;
  tenantId: string;
  userId: string | null;
  name: string;
  category: string;
  marketplace: string;
  tagSchema: string;
  status: string; // draft|ingesting|ingested|merged|enriching|paused|analyzed|done|failed
  config: { monthsBack?: number; topN?: number; minMonthlyRevenue?: number; priceBands?: string[] } | null;
  stats: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrProjectDetail extends CrProject {
  enriching: boolean;
  stats: {
    snapshots: number;
    records: number;
    enriched: number;
    pending: number;
    needsReview: number;
    reports: number;
  };
}

export interface CrRecord {
  id: string;
  asin: string;
  brand: string | null;
  title: string | null;
  detailUrl: string | null;
  imageUrl: string | null;
  firstSeen: string | null;
  lastSeen: string | null;
  monthsCount: number;
  isNew: boolean | null;
  tags: Record<string, any> | null;
  tagStatus: string;
  tagConfidence: number | null;
  enrichSource: string | null;
  needsReview: boolean;
  monthly: Record<string, { units?: number; revenue?: number; price?: number; rank?: number }> | null;
  createdAt: string;
}

export interface CrReportData {
  meta: { category: string; marketplace: string; uniqueAsins: number; months: string[]; generatedAt: string };
  monthlyTrend: Array<{
    month: string;
    revenue: number;
    units: number;
    byMaterial?: Record<string, number>;
    byPriceBand?: Record<string, number>;
    mom: number | null;
    yoy: number | null;
  }>;
  quarterly: Array<{
    quarter: string;
    totalRevenue: number;
    brandConcentration: { totalBrands: number; top50Share: number; top10: Array<{ brand: string; share: number; revenue: number }> };
    priceBandByMaterial?: Record<string, Record<string, number>>;
    newVsOld: { new: { revenue: number; asins: number; share: number }; old: { revenue: number; asins: number; share: number } };
    styleDistribution?: Record<string, number>;
    layoutDistribution?: Record<string, number>;
  }>;
  marketShareTrend: Record<string, { label: string; series: Array<{ month: string; total: number; share: Record<string, number> }> }>;
  competitors: Array<{
    brand: string;
    revenue: number;
    marketShare: number;
    asinCount: number;
    topMaterial?: string;
    topStyle?: string;
    priceRange?: { min: number; max: number };
  }>;
  internalDataAnalysis: { status: string; note?: string };
}

export interface CrReport {
  id: string;
  projectId: string;
  kind: string;
  data: CrReportData;
  createdAt: string;
}

/**
 * 上传一个文件到对象存储。返回创建好的 asset。
 *
 * 走**后端直传** `/assets/upload-direct`(multipart)而不是「预签名 URL + 浏览器直传 MinIO」:
 *   - 浏览器只跟同源的 API 通信 → 没有 MinIO 跨域(CORS)问题(本地最常见的"传不了");
 *   - 不依赖 S3_PUBLIC_ENDPOINT 能被浏览器直连(生产里它指向 api 域名、并不直通 MinIO,
 *     预签名直传会打到 API 没有的路由 → 必失败)。API 用内网地址写 MinIO,稳。
 */
export async function uploadFile(file: File): Promise<{ assetId: string; cdnUrl: string; mimeType: string }> {
  const token = getToken();
  const form = new FormData();
  form.append('file', file, file.name);
  // 注意:body 是 FormData 时**不要手动设 Content-Type**,浏览器会自动带上 multipart boundary。
  const res = await fetch(`${API_BASE}/assets/upload-direct`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`上传失败 (${res.status})${msg ? ': ' + msg.slice(0, 200) : ''}`);
  }
  const r = await res.json();
  return { assetId: r.assetId, cdnUrl: r.publicUrl ?? r.url ?? r.cdnUrl, mimeType: r.mimeType ?? file.type };
}

/** 流式订阅 Agent SSE。返回一个 cancel 函数。 */
export function streamAgentConverse(
  body: { conversationId?: string; taskId?: string; connectionId?: string; modelId?: string; profileId?: string; skillKeys?: string[]; text: string; attachments?: Array<{ assetId: string; cdnUrl: string; mimeType: string }> },
  onEvent: (event: any) => void,
  onSettled?: () => void,
): { cancel: () => void } {
  const ctrl = new AbortController();
  const delivery = createAgentDeltaBatcher(onEvent);
  let response: Response | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let readerCancellation: Promise<void> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelledByUser = false;
  let idleTimedOut = false;
  let terminalReceived = false;
  let failureEmitted = false;

  const cancelReader = () => {
    if (readerCancellation) return readerCancellation;
    try {
      const cancellation = reader ? reader.cancel() : response?.body?.cancel();
      if (cancellation) readerCancellation = cancellation.catch(() => {});
    } catch { /* body may already be locked or closed */ }
    return readerCancellation ?? Promise.resolve();
  };
  const clearIdleTimer = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
  const armIdleTimer = () => {
    clearIdleTimer();
    if (cancelledByUser || terminalReceived) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (cancelledByUser || terminalReceived) return;
      idleTimedOut = true;
      ctrl.abort(timeoutError('Agent 连接长时间无响应'));
      void cancelReader();
    }, AGENT_STREAM_IDLE_TIMEOUT_MS);
  };
  const fail = (message: string) => {
    if (cancelledByUser || terminalReceived || failureEmitted) return;
    failureEmitted = true;
    terminalReceived = true;
    delivery.push({ type: 'text_delta', delta: `⚠️ ${message}` });
    delivery.push({ type: 'done' });
  };

  (async () => {
    try {
      const send = async (token: string | null) => {
        const result = await fetchWithSignal(`${STREAM_BASE}/agent/converse`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        }, ctrl.signal);
        armIdleTimer();
        return result;
      };
      armIdleTimer();
      response = await send(getToken());
      // A 401 has not started a run; refresh once instead of making the user resend.
      if (response.status === 401) {
        cancelResponseBody(response);
        const token = await tryRefresh(ctrl.signal);
        ctrl.signal.throwIfAborted();
        if (token) response = await send(token);
        else setToken(null, null);
      }
      if (!response.ok || !response.body) {
        cancelResponseBody(response);
        // 关键:必须发一条可见错误 + 终止事件('done'),否则前端的 busy 永远卡在"生成中…",
        // 用户既看不到错误、也发不了下一条(只能刷新页面)。
        fail(`请求失败 (HTTP ${response.status})，请稍后重试。`);
        return;
      }
      if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
        cancelResponseBody(response);
        fail('服务返回了无效的流式响应，请稍后重试。');
        return;
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser((data) => {
        if (ctrl.signal.aborted || terminalReceived || data === '[DONE]') return;
        let event: AgentStreamEvent;
        try { event = JSON.parse(data); }
        catch { console.warn('[stream] ignored malformed SSE event'); return; }
        if (event && typeof event.type === 'string') {
          if (event.type === 'done') terminalReceived = true;
          delivery.push(event);
        }
      });
      while (!terminalReceived) {
        const { done, value } = await reader.read();
        ctrl.signal.throwIfAborted();
        if (done) {
          parser.push(decoder.decode());
          parser.finish();
          if (!terminalReceived) fail('连接提前结束，请重试。已收到的部分结果已保留。');
          break;
        }
        armIdleTimer();
        parser.push(decoder.decode(value, { stream: true }));
      }
    } catch (e: any) {
      // AbortError = 用户主动取消(取消按钮),UI 自己会收尾,不补事件。
      // 其它(网络断、流中途挂)必须发可见错误 + 'done' 解锁,否则卡死在"生成中…"。
      if (!cancelledByUser && !terminalReceived) {
        if (idleTimedOut) fail('连接长时间无响应，请重试。');
        else fail(`连接中断: ${e?.message || '未知错误'}，请重试。`);
      }
    } finally {
      clearIdleTimer();
      delivery.flush();
      delivery.cancel();
      await cancelReader();
      reader?.releaseLock();
      try { onSettled?.(); } catch { /* consumer cleanup must not reject the stream task */ }
    }
  })();
  return { cancel: () => {
    if (cancelledByUser) return;
    cancelledByUser = true;
    clearIdleTimer();
    delivery.flush();
    delivery.cancel();
    ctrl.abort();
    void cancelReader();
  } };
}
