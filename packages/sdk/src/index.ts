/**
 * @neptune-ai/sdk — Official TypeScript client
 *
 * Usage:
 *   import { NeptuneClient } from '@neptune-ai/sdk';
 *   const client = new NeptuneClient({ apiUrl: 'http://localhost:3001' });
 *   await client.login('me@example.com', 'pass');
 *   for await (const event of client.chat('帮我做无线耳机选品')) {
 *     console.log(event);
 *   }
 */
import { KeywordIntelNamespace } from './namespaces/keyword-intel.js';
import { ReviewMiningNamespace } from './namespaces/review-mining.js';
import { PpcAutopilotNamespace } from './namespaces/ppc-autopilot.js';
import { OpportunityFinderNamespace } from './namespaces/opportunity-finder.js';
import { ProfitPulseNamespace } from './namespaces/profit-pulse.js';
import { ListingStudioNamespace } from './namespaces/listing-studio.js';

export { KeywordIntelNamespace } from './namespaces/keyword-intel.js';
export { ReviewMiningNamespace } from './namespaces/review-mining.js';
export { PpcAutopilotNamespace } from './namespaces/ppc-autopilot.js';
export { OpportunityFinderNamespace } from './namespaces/opportunity-finder.js';
export { ProfitPulseNamespace } from './namespaces/profit-pulse.js';
export { ListingStudioNamespace } from './namespaces/listing-studio.js';
export * from './namespaces/keyword-intel.js';
export * from './namespaces/review-mining.js';
export * from './namespaces/ppc-autopilot.js';
export * from './namespaces/opportunity-finder.js';
export * from './namespaces/profit-pulse.js';
export type {
  ListingMarketplace,
  ListingModelTier,
  ListingDraftStatus,
  CreateDraftInput,
  GenerateCopyInput,
  AuditDraftInput,
  ListDraftsQuery,
  ListingDraftVersion,
  ListingAuditReport,
  ListingDraft,
  PublishResult,
  ListResult as ListingListResult,
} from './namespaces/listing-studio.js';

export interface ClientOptions {
  apiUrl?: string;
  accessToken?: string;
  refreshToken?: string;
  /** Hook called when token gets refreshed (so user can persist) */
  onTokenRefresh?: (access: string, refresh: string) => void;
}

export interface AgentEvent {
  conversationId?: string;
  type: string;
  delta?: string;
  toolUseId?: string;
  name?: string;
  input?: any;
  output?: any;
  artifacts?: any[];
  durationMs?: number;
  error?: string;
  steps?: Array<{ id: string; tool: string; dependsOn?: string[] }>;
}

export class NeptuneClient {
  private apiUrl: string;
  private accessToken?: string;
  private refreshToken?: string;
  private onTokenRefresh?: ClientOptions['onTokenRefresh'];

  keywordIntel!: KeywordIntelNamespace;
  reviewMining!: ReviewMiningNamespace;
  ppcAutopilot!: PpcAutopilotNamespace;
  opportunityFinder!: OpportunityFinderNamespace;
  profitPulse!: ProfitPulseNamespace;
  listingStudio!: ListingStudioNamespace;

  constructor(opts: ClientOptions = {}) {
    this.apiUrl = (opts.apiUrl ?? 'http://localhost:3001').replace(/\/+$/, '');
    this.accessToken = opts.accessToken;
    this.refreshToken = opts.refreshToken;
    this.onTokenRefresh = opts.onTokenRefresh;

    const boundRequest = this.request.bind(this) as <T>(p: string, init?: RequestInit) => Promise<T>;
    this.keywordIntel = new KeywordIntelNamespace(boundRequest);
    this.reviewMining = new ReviewMiningNamespace(boundRequest);
    this.ppcAutopilot = new PpcAutopilotNamespace(boundRequest);
    this.opportunityFinder = new OpportunityFinderNamespace(boundRequest);
    this.profitPulse = new ProfitPulseNamespace(boundRequest);
    this.listingStudio = new ListingStudioNamespace(boundRequest);
  }

  async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
    const res = await fetch(`${this.apiUrl}/api/v1${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
        ...init.headers,
      },
    });
    if (res.status === 401 && retry && this.refreshToken) {
      await this.tryRefresh();
      return this.request<T>(path, init, false);
    }
    if (!res.ok) {
      let body: any = {};
      try { body = await res.json(); } catch {}
      throw new NeptuneApiError(res.status, body);
    }
    return res.json() as Promise<T>;
  }

  private async tryRefresh() {
    if (!this.refreshToken) throw new Error('no refresh token');
    const res = await fetch(`${this.apiUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: this.refreshToken }),
    });
    if (!res.ok) throw new Error(`refresh failed: ${res.status}`);
    const data = (await res.json()) as { accessToken: string; refreshToken: string };
    this.accessToken = data.accessToken;
    this.refreshToken = data.refreshToken;
    this.onTokenRefresh?.(data.accessToken, data.refreshToken);
  }

  // ───────────── auth ─────────────
  async register(email: string, password: string, displayName?: string) {
    const r = await this.request<{ accessToken: string; refreshToken: string; user: any }>(
      '/auth/register',
      { method: 'POST', body: JSON.stringify({ email, password, displayName }) },
    );
    this.accessToken = r.accessToken;
    this.refreshToken = r.refreshToken;
    this.onTokenRefresh?.(r.accessToken, r.refreshToken);
    return r;
  }

  async login(email: string, password: string) {
    const r = await this.request<{ accessToken: string; refreshToken: string; user: any }>(
      '/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
    );
    this.accessToken = r.accessToken;
    this.refreshToken = r.refreshToken;
    this.onTokenRefresh?.(r.accessToken, r.refreshToken);
    return r;
  }

  me() { return this.request<{ userId: string; tenantId: string; email: string }>('/auth/me'); }
  balance() { return this.request<{ credits: number }>('/billing/balance'); }
  quota() { return this.request<any>('/billing/quota'); }

  // ───────────── agent chat (streaming) ─────────────
  async *chat(text: string, opts: { conversationId?: string; attachments?: any[] } = {}): AsyncGenerator<AgentEvent> {
    const res = await fetch(`${this.apiUrl}/api/v1/agent/converse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}),
      },
      body: JSON.stringify({ text, ...opts }),
    });
    if (!res.ok || !res.body) throw new NeptuneApiError(res.status, await res.text());

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of chunk.split('\n')) {
          if (line.startsWith('data: ')) {
            try { yield JSON.parse(line.slice(6)) as AgentEvent; } catch {}
          }
        }
      }
    }
  }

  // ───────────── image jobs ─────────────
  createImageJob(opts: { featureCode: string; inputs: any; count?: number }) {
    return this.request<{ jobId: string; estimatedCredits: number; estimatedSeconds: number }>(
      '/image/jobs',
      { method: 'POST', body: JSON.stringify(opts) },
    );
  }
  getImageJob(id: string) { return this.request<any>(`/image/jobs/${id}`); }

  // ───────────── workflows ─────────────
  listWorkflows() { return this.request<any[]>('/workflows'); }
  executeWorkflow(id: string) { return this.request<any>(`/workflows/${id}/execute`, { method: 'POST' }); }

  // ───────────── memory ─────────────
  listMemories(category?: string) {
    return this.request<any[]>(`/memory${category ? `?category=${category}` : ''}`);
  }
  saveMemory(key: string, value: string, category?: string) {
    return this.request<any>('/memory', { method: 'POST', body: JSON.stringify({ key, value, category }) });
  }

  // ───────────── safety + router ─────────────
  scan(text: string) { return this.request<any>('/safety/scan', { method: 'POST', body: JSON.stringify({ text }) }); }
  routeDecide(prompt: string, opts: { hint?: 'fast' | 'best' } = {}) {
    return this.request<any>('/router/decide', { method: 'POST', body: JSON.stringify({ prompt, ...opts }) });
  }
}

export class NeptuneApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(typeof body === 'string' ? body : body?.detail ?? body?.title ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}
