/**
 * API client 扩展 —— 新功能模块（amazon-sp / stripe / email / notification / ingestion / workflow-engine）。
 * 复用 api.ts 的 request()（带 token + 401 refresh）。拆分文件避免 api.ts 过长。
 */
import { request } from './api';

// ─────────────── Amazon SP-API ───────────────

export interface AmazonAccount {
  id: string;
  sellerId: string;
  marketplaceId: string;
  accountName: string | null;
  region: string;
  syncStatus: string;
  lastSyncAt: string | null;
  syncError: string | null;
  createdAt: string;
}

export const amazonApi = {
  listAccounts: (signal?: AbortSignal) => request<AmazonAccount[]>('/amazon-sp/accounts', { signal }),
  createAccount: (body: { sellerId: string; marketplaceId: string; refreshToken: string; accountName?: string; region?: string; lwaClientId?: string }) =>
    request<AmazonAccount>('/amazon-sp/accounts', { method: 'POST', body: JSON.stringify(body) }),
  deleteAccount: (id: string) => request<{ deleted: boolean }>(`/amazon-sp/accounts/${id}`, { method: 'DELETE' }),

  syncOrders: (id: string, sinceDays = 7, signal?: AbortSignal) =>
    request<{ ingested: number; skipped: number; errors: number }>(`/amazon-sp/accounts/${id}/sync-orders?sinceDays=${sinceDays}`, { method: 'POST', signal }),
  listOrders: (id: string, limit = 50, status?: string, signal?: AbortSignal) =>
    request<any[]>(`/amazon-sp/accounts/${id}/orders?limit=${limit}${status ? `&status=${status}` : ''}`, { signal }),
  ordersSummary: (id: string, days = 30, signal?: AbortSignal) =>
    request<{ totalAmount: number; orderCount: number; avgOrderValue: number; byDay: Array<{ day: string; orders: number; amountCents: number }> }>(
      `/amazon-sp/accounts/${id}/orders/summary?days=${days}`,
      { signal },
    ),

  syncInventory: (id: string, signal?: AbortSignal) =>
    request<{ ingested: number; updated: number; errors: number }>(`/amazon-sp/accounts/${id}/sync-inventory`, { method: 'POST', signal }),
  listInventory: (id: string, signal?: AbortSignal) => request<any[]>(`/amazon-sp/accounts/${id}/inventory`, { signal }),
  stockRisk: (id: string, signal?: AbortSignal) =>
    request<Array<{ sku: string; asin: string | null; productName: string | null; fulfillableQuantity: number; avgDailySales: number; daysOfStock: number | null; risk: string }>>(
      `/amazon-sp/accounts/${id}/inventory/stock-risk`,
      { signal },
    ),

  syncAds: (id: string, signal?: AbortSignal) => request<{ campaigns: number; updated: number }>(`/amazon-sp/accounts/${id}/sync-ads`, { method: 'POST', signal }),
  listCampaigns: (id: string, signal?: AbortSignal) => request<any[]>(`/amazon-sp/accounts/${id}/ads/campaigns`, { signal }),
  adsSummary: (id: string, signal?: AbortSignal) =>
    request<{ totalSpendCents: number; totalSalesCents: number; avgAcos: number | null; activeCount: number; pausedCount: number; topByAcos: any[] }>(
      `/amazon-sp/accounts/${id}/ads/summary`,
      { signal },
    ),
  pauseCampaign: (id: string, campaignId: string, signal?: AbortSignal) =>
    request<{ ok: boolean }>(`/amazon-sp/accounts/${id}/ads/campaigns/${campaignId}/pause`, { method: 'POST', signal }),

  listReports: (id: string, signal?: AbortSignal) => request<any[]>(`/amazon-sp/accounts/${id}/reports`, { signal }),
  requestReport: (id: string, reportType: string, startDate?: string, endDate?: string, signal?: AbortSignal) =>
    request<{ id: string; reportId: string }>(`/amazon-sp/accounts/${id}/reports`, {
      method: 'POST',
      body: JSON.stringify({ reportType, startDate, endDate }),
      signal,
    }),
};

// ─────────────── Stripe subscription ───────────────

export interface BillingPlan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  monthlyCents: number;
  yearlyCents: number | null;
  monthlyCredits: number;
  limits: any;
  sortOrder: number;
}

export const stripeApi = {
  plans: () => request<BillingPlan[]>('/stripe/plans'),
  subscription: () => request<any>('/stripe/subscription'),
  checkout: (planCode: string, successUrl: string, cancelUrl: string, interval: 'monthly' | 'yearly' = 'monthly') =>
    request<{ checkoutUrl: string }>('/stripe/checkout', { method: 'POST', body: JSON.stringify({ planCode, interval, successUrl, cancelUrl }) }),
  portal: (returnUrl: string) => request<{ url: string }>('/stripe/portal', { method: 'POST', body: JSON.stringify({ returnUrl }) }),
  changePlan: (planCode: string) => request<{ ok: boolean }>('/stripe/change-plan', { method: 'POST', body: JSON.stringify({ planCode }) }),
  cancel: (atPeriodEnd = true) => request<{ ok: boolean }>('/stripe/cancel', { method: 'POST', body: JSON.stringify({ atPeriodEnd }) }),
  invoices: () => request<any[]>('/stripe/invoices'),
};

// ─────────────── Email campaigns ───────────────

export interface EmailCampaignRow {
  id: string;
  name: string;
  subject: string;
  status: string;
  totalRecipients: number;
  sentCount: number;
  openCount: number;
  clickCount: number;
  unsubscribeCount: number;
  bounceCount: number;
  sentAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export const emailApi = {
  // contacts
  listContacts: (opts: { tag?: string; search?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.tag) qs.set('tag', opts.tag);
    if (opts.search) qs.set('search', opts.search);
    if (opts.limit) qs.set('limit', String(opts.limit));
    return request<any[]>(`/email/contacts?${qs.toString()}`);
  },
  contactStats: () => request<{ total: number; subscribed: number; bounced: number; unsubscribed: number }>('/email/contacts/stats'),
  upsertContact: (body: any) => request<any>('/email/contacts', { method: 'POST', body: JSON.stringify(body) }),
  bulkImport: (rows: any[]) => request<{ imported: number; skipped: number }>('/email/contacts/import', { method: 'POST', body: JSON.stringify({ rows }) }),
  syncAmazon: (accountId: string) => request<{ synced: number }>(`/email/contacts/sync-amazon/${accountId}`, { method: 'POST' }),
  // segments
  listSegments: () => request<any[]>('/email/segments'),
  createSegment: (body: { name: string; description?: string; filter: any }) => request<any>('/email/segments', { method: 'POST', body: JSON.stringify(body) }),
  countSegment: (id: string) => request<{ count: number }>(`/email/segments/${id}/count`, { method: 'POST' }),
  previewSegment: (id: string) => request<{ contacts: any[] }>(`/email/segments/${id}/preview`, { method: 'POST' }),
  // templates
  listTemplates: () => request<any[]>('/email/templates'),
  upsertTemplate: (body: any) => request<any>('/email/templates', { method: 'POST', body: JSON.stringify(body) }),
  // campaigns
  listCampaigns: (signal?: AbortSignal) => request<EmailCampaignRow[]>('/email/campaigns', { signal }),
  getCampaign: (id: string) => request<any>(`/email/campaigns/${id}`),
  createCampaign: (body: any) => request<any>('/email/campaigns', { method: 'POST', body: JSON.stringify(body) }),
  launch: (id: string) => request<{ recipients: number }>(`/email/campaigns/${id}/launch`, { method: 'POST' }),
  pause: (id: string) => request<any>(`/email/campaigns/${id}/pause`, { method: 'POST' }),
};

// ─────────────── Notifications ───────────────

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  actionUrl: string | null;
  read: boolean;
  createdAt: string;
}

export const notificationApi = {
  list: (unreadOnly = false, limit = 50) => request<Notification[]>(`/notifications?unreadOnly=${unreadOnly}&limit=${limit}`),
  unreadCount: () => request<{ count: number }>('/notifications/unread-count'),
  markRead: (ids: string[]) => request<{ marked: number }>('/notifications/mark-read', { method: 'POST', body: JSON.stringify({ ids }) }),
  markAllRead: () => request<{ marked: number }>('/notifications/mark-all-read', { method: 'POST' }),
  getPreferences: () => request<any>('/notifications/preferences'),
  updatePreferences: (body: any) => request<any>('/notifications/preferences', { method: 'POST', body: JSON.stringify(body) }),
};

// ─────────────── Ingestion + Knowledge base ───────────────

export const MAX_INGESTION_PDF_BYTES = 25 * 1024 * 1024;

export interface IngestionJob {
  id: string;
  source: 'pdf_upload' | 'url' | 'html_paste';
  uri: string | null;
  title: string | null;
  tags: string[];
  status: 'queued' | 'fetching' | 'parsing' | 'chunking' | 'embedding' | 'done' | 'failed';
  resultDocId: string | null;
  progressPhase: string | null;
  progressPct: number;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  source: string;
  chunkCount: number;
  status: string;
  createdAt: string;
}

export interface RagSearchResult {
  docTitle: string;
  ordinal: number;
  score: number;
  text: string;
}

export interface ConfirmedPdfAsset {
  assetId: string;
  assetUrl: string;
  sizeBytes: number;
}

export const ingestionApi = {
  uploadPdfAsset: async (file: File, signal?: AbortSignal): Promise<ConfirmedPdfAsset> => {
    const name = file.name.trim();
    const mimeType = file.type.toLowerCase().split(';')[0].trim();
    if (!name.toLowerCase().endsWith('.pdf') || (mimeType && mimeType !== 'application/pdf')) {
      throw new Error('请选择 PDF 文件');
    }
    if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_INGESTION_PDF_BYTES) {
      throw new Error('PDF 文件必须小于或等于 25 MiB');
    }

    const intent = await request<{
      assetId: string;
      uploadUrl: string;
      publicUrl: string;
      headers: Record<string, string>;
    }>('/assets/upload-url', {
      method: 'POST',
      body: JSON.stringify({ filename: name, mimeType: 'application/pdf', sizeBytes: file.size }),
      signal,
    });
    const uploaded = await fetch(intent.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', ...intent.headers },
      body: file,
      signal,
    });
    if (!uploaded.ok) {
      try { void uploaded.body?.cancel(); } catch { /* response body may already be closed */ }
      throw new Error(`PDF 上传失败 (HTTP ${uploaded.status})`);
    }
    try { void uploaded.body?.cancel(); } catch { /* empty upload responses have no body */ }
    signal?.throwIfAborted();

    const confirmed = await request<{ id: string; cdnUrl: string | null; sizeBytes: number; mimeType: string }>('/assets/confirm', {
      method: 'POST',
      body: JSON.stringify({ assetId: intent.assetId }),
      signal,
    });
    const assetUrl = confirmed.cdnUrl || intent.publicUrl;
    if (confirmed.mimeType !== 'application/pdf' || confirmed.sizeBytes > MAX_INGESTION_PDF_BYTES || !assetUrl) {
      throw new Error('已上传文件未通过 PDF 校验');
    }
    return { assetId: confirmed.id, assetUrl, sizeBytes: confirmed.sizeBytes };
  },
  ingestUrl: (url: string, title?: string, tags?: string[], signal?: AbortSignal) => request<{ jobId: string }>('/ingestion/url', {
    method: 'POST', body: JSON.stringify({ url, title, tags }), signal,
  }),
  ingestHtml: (html: string, title?: string, tags?: string[], signal?: AbortSignal) => request<{ jobId: string }>('/ingestion/html', {
    method: 'POST', body: JSON.stringify({ html, title, tags }), signal,
  }),
  ingestPdf: (s3Url: string, title?: string, tags?: string[], signal?: AbortSignal) => request<{ jobId: string }>('/ingestion/pdf', {
    method: 'POST', body: JSON.stringify({ s3Url, title, tags }), signal,
  }),
  listJobs: (limit = 50, signal?: AbortSignal) => request<IngestionJob[]>(`/ingestion/jobs?limit=${limit}`, { signal }),
  getJob: (id: string, signal?: AbortSignal) => request<IngestionJob>(`/ingestion/jobs/${encodeURIComponent(id)}`, { signal }),
};

export const ragApi = {
  listDocs: (signal?: AbortSignal) => request<KnowledgeDoc[]>('/rag/docs', { signal }),
  deleteDoc: (id: string, signal?: AbortSignal) => request<{ deleted: boolean }>(`/rag/docs/${encodeURIComponent(id)}`, { method: 'DELETE', signal }),
  retrieve: (query: string, tags?: string[], signal?: AbortSignal) => request<RagSearchResult[]>('/rag/retrieve', {
    method: 'POST', body: JSON.stringify({ query, tags }), signal,
  }),
  ingestText: (title: string, text: string, tags?: string[], signal?: AbortSignal) =>
    request<{ docId: string; chunkCount: number }>('/rag/ingest', { method: 'POST', body: JSON.stringify({ title, text, tags }), signal }),
};

// ─────────────── Workflow engine ───────────────

export interface WfValidationIssue { level: 'error' | 'warning'; code: string; message: string; nodeId?: string; edge?: { from: string; to: string } }
export interface WfValidationResult { ok: boolean; errors: WfValidationIssue[]; warnings: WfValidationIssue[] }

export const workflowEngineApi = {
  actions: () => request<Array<{ type: string; description: string; paramsSchema: any; avgDurationSec: number }>>('/workflow-engine/actions'),
  validate: (definition: any, options: { signal?: AbortSignal } = {}) => request<WfValidationResult>('/workflow-engine/validate', {
    method: 'POST',
    body: JSON.stringify({ definition }),
    signal: options.signal,
  }),
  list: () => request<any[]>('/workflow-engine'),
  get: (id: string) => request<any>(`/workflow-engine/${id}`),
  create: (body: { name: string; description?: string; definition: any }) => request<any>('/workflow-engine', { method: 'POST', body: JSON.stringify(body) }),
  updateDef: (id: string, definition: any) => request<any>(`/workflow-engine/${id}/definition`, { method: 'PUT', body: JSON.stringify({ definition }) }),
  activate: (id: string, version: number) => request<any>(`/workflow-engine/${id}/activate/${version}`, { method: 'POST' }),
  run: (id: string, inputs: Record<string, any> = {}) => request<{ runId: string; status: string; outputs: any }>(`/workflow-engine/${id}/run`, { method: 'POST', body: JSON.stringify({ inputs }) }),
  listRuns: (id: string, limit = 50) => request<any[]>(`/workflow-engine/${id}/runs?limit=${limit}`),
  getRun: (runId: string) => request<any>(`/workflow-engine/runs/${runId}`),
  addTrigger: (id: string, kind: string, config: any) => request<any>(`/workflow-engine/${id}/triggers`, { method: 'POST', body: JSON.stringify({ kind, config }) }),
  // Debugger / replay
  replay: (runId: string) =>
    request<{
      run: any;
      workflow: any;
      version: any;
      steps: Array<{
        id: string;
        order: number;
        nodeId: string;
        nodeType: string;
        status: string;
        attempt: number;
        startedAt: string | null;
        finishedAt: string | null;
        durationMs: number | null;
        inputs: any;
        outputs: any;
        errorMessage: string | null;
      }>;
      fixture: any;
    }>(`/workflow-engine/runs/${runId}/replay`),
  rerunFromStep: (runId: string, stepId: string, overrideInputs?: Record<string, any>) =>
    request<{ newRunId: string; status: string; reusedAncestors: number; seededCount: number; fromStepId: string; fromNodeId: string }>(
      `/workflow-engine/runs/${runId}/rerun-from/${stepId}`,
      { method: 'POST', body: JSON.stringify({ overrideInputs: overrideInputs ?? {} }) },
    ),
  // Stream D — live SSE URL (caller wires up EventSource). Token is appended
  // because browser EventSource cannot set Authorization headers. The API
  // also accepts a Bearer header if you proxy through your own fetch.
  runStreamUrl: (runId: string, token: string | null) => {
    const base = `/api/v1/workflow-engine/runs/${runId}/stream`;
    return token ? `${base}?access_token=${encodeURIComponent(token)}` : base;
  },
  // Templates
  templates: {
    list: (category?: string) =>
      request<WfTemplateSummary[]>(`/workflow-engine/templates${category ? `?category=${encodeURIComponent(category)}` : ''}`),
    categories: () => request<Array<{ key: string; count: number }>>('/workflow-engine/templates/categories'),
    preview: (key: string) => request<WfTemplateDetail>(`/workflow-engine/templates/${key}/preview`),
    clone: (key: string, body: { name?: string; description?: string } = {}) =>
      request<{ id: string; name: string; description: string | null; status: string; fromTemplate: string }>(
        `/workflow-engine/templates/${key}/clone`,
        { method: 'POST', body: JSON.stringify(body) },
      ),
  },
  // Analytics (Stream F)
  analytics: {
    overview: (id: string, days = 7) =>
      request<WfAnalyticsOverview>(`/workflow-engine/${id}/analytics/overview?days=${days}`),
    kpi: (id: string, days = 7) =>
      request<WfKpiStrip>(`/workflow-engine/${id}/analytics/kpi?days=${days}`),
    successRate: (id: string, days = 14) =>
      request<WfSuccessRate>(`/workflow-engine/${id}/analytics/success-rate?days=${days}`),
    latency: (id: string, days = 14) =>
      request<WfLatencyPercentiles>(`/workflow-engine/${id}/analytics/latency?days=${days}`),
    topNodes: (id: string, days = 14, limit = 10) =>
      request<WfTopFailingNode[]>(`/workflow-engine/${id}/analytics/top-nodes?days=${days}&limit=${limit}`),
    failureHeatmap: (id: string, days = 7) =>
      request<WfFailureHeatmap>(`/workflow-engine/${id}/analytics/failure-heatmap?days=${days}`),
    retryHeatmap: (id: string, days = 7) =>
      request<WfRetryHeatmapRow[]>(`/workflow-engine/${id}/analytics/retry-heatmap?days=${days}`),
    costTrend: (id: string, days = 30) =>
      request<WfCostTrend>(`/workflow-engine/${id}/analytics/cost-trend?days=${days}`),
    dlq: (id: string) =>
      request<{ open: number; resolved: number }>(`/workflow-engine/${id}/analytics/dlq`),
    tenantOverview: (days = 7) =>
      request<WfTenantAnalyticsOverview>(`/workflow-engine/analytics/tenant-overview?days=${days}`),
  },
  // Alert rules (Stream F)
  alertRules: {
    list: (workflowId?: string) =>
      request<WfAlertRule[]>(`/workflow-engine/alert-rules${workflowId ? `?workflowId=${workflowId}` : ''}`),
    get: (id: string) => request<WfAlertRule>(`/workflow-engine/alert-rules/${id}`),
    presets: () => request<WfAlertRulePreset[]>('/workflow-engine/alert-rules/presets'),
    firings: (q: { ruleId?: string; workflowId?: string; limit?: number } = {}) => {
      const p = new URLSearchParams();
      if (q.ruleId) p.set('ruleId', q.ruleId);
      if (q.workflowId) p.set('workflowId', q.workflowId);
      if (q.limit != null) p.set('limit', String(q.limit));
      return request<WfAlertFiring[]>(`/workflow-engine/alert-rules/firings?${p.toString()}`);
    },
    create: (body: WfAlertRuleInput) =>
      request<WfAlertRule>('/workflow-engine/alert-rules', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: string, body: Partial<WfAlertRuleInput>) =>
      request<WfAlertRule>(`/workflow-engine/alert-rules/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    toggle: (id: string, enabled: boolean) =>
      request<WfAlertRule>(`/workflow-engine/alert-rules/${id}/toggle`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
    evaluate: (id: string) =>
      request<WfAlertEvaluation>(`/workflow-engine/alert-rules/${id}/evaluate`, { method: 'POST' }),
    remove: (id: string) =>
      request<{ deleted: boolean }>(`/workflow-engine/alert-rules/${id}`, { method: 'DELETE' }),
  },
};

// ─────────────── Analytics types (Stream F) ───────────────

export interface WfSlaBurn {
  total: number; failed: number; errorBudget: number; burnRatio: number;
  targetSuccessRate: number; status: 'ok' | 'warn' | 'over';
}
export interface WfKpiStrip {
  windowDays: number; totalRuns: number; succeeded: number; failed: number; running: number;
  successRate: number; p50Ms: number; p95Ms: number; p99Ms: number; avgMs: number;
  slaBurn: WfSlaBurn; lastRunAt: string | null;
}
export interface WfSuccessRatePoint { bucket: string; total: number; succeeded: number; failed: number; successRate: number }
export interface WfSuccessRate { sizeSec: number; points: WfSuccessRatePoint[] }
export interface WfLatencyPoint { bucket: string; n: number; p50: number; p95: number; p99: number; avg: number }
export interface WfLatencyPercentiles { sizeSec: number; points: WfLatencyPoint[] }
export interface WfTopFailingNode { nodeId: string; nodeType: string; total: number; failed: number; failureRate: number; avgMs: number }
export interface WfFailureHeatmap {
  sizeSec: number; buckets: string[]; nodes: string[];
  cells: Array<{ nodeId: string; bucket: string; count: number }>;
}
export interface WfRetryHeatmapRow { nodeId: string; maxAttempts: number; retriedSteps: number }
export interface WfCostTrendPoint { day: string; credits: number; entries: number; runs: number; runtimeSec: number }
export interface WfCostTrend { windowDays: number; series: WfCostTrendPoint[] }
export interface WfAnalyticsOverview {
  kpi: WfKpiStrip;
  success: WfSuccessRate;
  latency: WfLatencyPercentiles;
  topFailingNodes: WfTopFailingNode[];
  dlq: { open: number; resolved: number };
}
export interface WfTenantAnalyticsOverview {
  windowDays: number;
  total: number; succeeded: number; failed: number; successRate: number;
  byWorkflow: Array<{ workflowId: string; total: number; succeeded: number; failed: number; successRate: number }>;
}

// ─────────────── Alert rule types (Stream F) ───────────────

export type WfAlertRuleKind = 'failure_rate' | 'sla_breach' | 'dlq_growth' | 'dead_trigger';
export type WfAlertSeverity = 'info' | 'warning' | 'critical';

export interface WfAlertRule {
  id: string;
  tenantId: string;
  workflowId: string | null;
  name: string;
  kind: WfAlertRuleKind;
  severity: WfAlertSeverity;
  enabled: boolean;
  windowMin: number;
  threshold: number;
  minSamples: number;
  cooldownMin: number;
  config: Record<string, any>;
  lastEvalAt: string | null;
  lastFiredAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WfAlertRuleInput {
  name: string;
  kind: WfAlertRuleKind;
  workflowId?: string | null;
  severity?: WfAlertSeverity;
  enabled?: boolean;
  windowMin?: number;
  threshold: number;
  minSamples?: number;
  cooldownMin?: number;
  config?: Record<string, any> | null;
}

export interface WfAlertRulePreset {
  kind: WfAlertRuleKind;
  label: string;
  description: string;
  defaultThreshold: number;
  unit: string;
  defaultWindowMin: number;
  defaultMinSamples: number;
  defaultSeverity: WfAlertSeverity;
}

export interface WfAlertFiring {
  id: string;
  ruleId: string;
  tenantId: string;
  workflowId: string | null;
  severity: WfAlertSeverity;
  message: string;
  observedVal: number;
  threshold: number;
  windowMin: number;
  context: Record<string, any> | null;
  notificationId: string | null;
  firedAt: string;
}

export interface WfAlertEvaluation {
  ruleId: string;
  fired: boolean;
  reason: string;
  observedVal: number;
  threshold: number;
  windowMin: number;
  context?: Record<string, any>;
}

export interface WfTemplateInputField {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'select' | 'multiselect' | 'textarea';
  required?: boolean;
  placeholder?: string;
  options?: string[];
  default?: string | number | boolean;
  help?: string;
}

export interface WfTemplateSummary {
  key: string;
  name: string;
  category: string;
  shortDescription: string;
  longDescription: string;
  estimatedDurationSec: number;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  tags: string[];
  icon: string;
  highlights: string[];
  inputsForm: WfTemplateInputField[];
}

export type WfTemplateDetail = WfTemplateSummary & { definition: { nodes: any[]; edges: any[]; inputs?: any } };

// ─────────────── Multi-channel publish ───────────────

export interface PublishChannelCapability {
  channel: string;
  validationAvailable: boolean;
  exportAvailable: boolean;
  publishingAvailable: boolean;
  reason: string;
}

export const publishApi = {
  channels: () => request<{ channels: PublishChannelCapability[] }>('/publish/channels'),
  listProducts: () => request<any[]>('/publish/products'),
  getProduct: (id: string) => request<any>(`/publish/products/${id}`),
  createProduct: (body: any) => request<any>('/publish/products', { method: 'POST', body: JSON.stringify(body) }),
  addTarget: (productId: string, channel: string) => request<any>(`/publish/products/${productId}/targets`, { method: 'POST', body: JSON.stringify({ channel }) }),
  validateTarget: (targetId: string) => request<{ ok: boolean; errors: string[]; warnings: string[] }>(`/publish/targets/${targetId}/validate`, { method: 'POST' }),
  exportTarget: (targetId: string) => request<{ channelPayload: Record<string, unknown>; warnings: string[]; capability: PublishChannelCapability; externallyPublished: false }>(`/publish/targets/${targetId}/export`, { method: 'POST' }),
  publishTarget: (targetId: string) => request<{ queued: boolean }>(`/publish/targets/${targetId}/publish`, { method: 'POST' }),
  publishAll: (productId: string) => request<{ results: Array<{ channel: string; ok: boolean; errors?: string[] }> }>(`/publish/products/${productId}/publish-all`, { method: 'POST' }),
};

// ─────────────── Compliance (SOC2/GDPR) ───────────────

export const complianceApi = {
  overview: () => request<{ dsarOpen: number; dsarOverdue: number; retentionPoliciesActive: number; auditEventsLast30d: number }>('/admin/compliance/overview'),
  listDsar: () => request<any[]>('/admin/compliance/dsar'),
  createDsar: (subjectEmail: string, type: 'export' | 'delete' | 'rectify', reason?: string) =>
    request<any>('/admin/compliance/dsar', { method: 'POST', body: JSON.stringify({ subjectEmail, type, reason }) }),
  processExport: (id: string) => request<{ data: any; summary: any }>(`/admin/compliance/dsar/${id}/process-export`, { method: 'POST' }),
  processDelete: (id: string) => request<{ summary: any }>(`/admin/compliance/dsar/${id}/process-delete`, { method: 'POST' }),
  rejectDsar: (id: string, reason: string) => request<any>(`/admin/compliance/dsar/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
  dataTypes: () => request<{ dataTypes: string[] }>('/admin/compliance/retention/data-types'),
  listPolicies: () => request<any[]>('/admin/compliance/retention'),
  upsertPolicy: (dataType: string, retentionDays: number, enabled = true) =>
    request<any>('/admin/compliance/retention', { method: 'POST', body: JSON.stringify({ dataType, retentionDays, enabled }) }),
  runPolicy: (id: string) => request<{ dataType: string; deleted: number }>(`/admin/compliance/retention/${id}/run`, { method: 'POST' }),
  auditStats: (days = 30) => request<{ days: number; byAction: Array<{ action: string; count: number }> }>(`/admin/compliance/access-audit/stats?days=${days}`),
  queryAudit: (opts: { resourceType?: string; action?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.resourceType) qs.set('resourceType', opts.resourceType);
    if (opts.action) qs.set('action', opts.action);
    if (opts.limit) qs.set('limit', String(opts.limit));
    return request<any[]>(`/admin/compliance/access-audit?${qs.toString()}`);
  },
};

// ─────────────── workflows (DAG editor) ───────────────

export interface WorkflowGraph {
  /** 节点。label 是 UI 显示名(由工具库 preset 或模板写入);后端按 JSON 透传,前端拿来渲染。 */
  nodes: Array<{ id: string; tool: string; label?: string; input?: any; position?: { x: number; y: number } }>;
  edges: Array<{ source: string; target: string }>;
}
export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string | null;
  updatedAt: string;
  graph: WorkflowGraph;
}
export interface WorkflowRunResult {
  status: string;
  totalDurationMs: number;
  steps: Array<{ nodeId: string; tool: string; status: string; durationMs?: number; output?: any; error?: string }>;
}

export const workflowApi = {
  list: () => request<WorkflowTemplate[]>('/workflows'),
  get: (id: string) => request<WorkflowTemplate>(`/workflows/${id}`),
  create: (body: { name: string; description?: string; graph: WorkflowGraph }) =>
    request<WorkflowTemplate>('/workflows', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: string, body: { name?: string; description?: string; graph?: WorkflowGraph }) =>
    request<WorkflowTemplate>(`/workflows/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  remove: (id: string) => request<{ deleted: boolean }>(`/workflows/${id}`, { method: 'DELETE' }),
  execute: (id: string) => request<WorkflowRunResult>(`/workflows/${id}/execute`, { method: 'POST' }),
};

// ─────────────── shared helpers ───────────────

export function fmtCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format((cents ?? 0) / 100);
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('zh-CN');
}
