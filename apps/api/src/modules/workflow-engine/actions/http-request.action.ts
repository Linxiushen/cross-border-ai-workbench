import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';

/**
 * http_request action —— 对外发 HTTP 请求（GET/POST/PUT/DELETE/PATCH）。
 * 适合: workflow 里调用第三方 API、自家 API、webhook 转发。
 *
 * params:
 *   method: 'GET' | 'POST' | ...
 *   url: string (支持 {{templating}})
 *   headers?: Record<string,string>
 *   body?: any (JSON)
 *   timeout_sec?: number 默认 30
 *   expected_status?: number[] 默认 200..299
 *
 * outputs:
 *   status: number
 *   body: parsed JSON if content-type matches, else raw string
 *   headers: Record<string,string>
 *   ok: boolean
 *
 * Security:
 *   - timeout 强制 ≤ 60s
 *   - body size 限制 5MB
 *   - 不允许内网地址 (10.* / 192.168.* / 127.* / localhost) —— 防 SSRF
 */
@Injectable()
export class HttpRequestAction implements WorkflowAction {
  type = 'http_request' as const;
  description = '发起 HTTP 请求到外部 URL，返回 status / body / headers';
  avgDurationSec = 2;
  paramsSchema = {
    method: { type: 'string', required: true, description: 'GET / POST / PUT / DELETE / PATCH' },
    url: { type: 'string', required: true, description: '完整 URL；不允许内网地址' },
    headers: { type: 'object', description: 'HTTP headers' },
    body: { type: 'any', description: 'JSON 请求体' },
    timeout_sec: { type: 'integer', description: '超时秒数，最大 60' },
    expected_status: { type: 'array', description: '可接受的 HTTP 状态码列表；默认 200..299' },
  };

  async execute(params: Record<string, any>, _ctx: ActionContext): Promise<ActionResult> {
    const method = String(params.method ?? 'GET').toUpperCase();
    const url = String(params.url ?? '');
    if (!url) throw new Error('url required');
    if (!isExternalUrl(url)) {
      throw new Error(`url blocked (internal/loopback): ${url}`);
    }
    const timeoutMs = Math.min((Number(params.timeout_sec) || 30) * 1000, 60_000);
    const headers: Record<string, string> = params.headers ?? {};
    headers['User-Agent'] = headers['User-Agent'] ?? 'Neptune-Workflow/1.0';
    if (params.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: params.body ? (typeof params.body === 'string' ? params.body : JSON.stringify(params.body)) : undefined,
        signal: ctrl.signal,
      });
      const rawHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => { rawHeaders[k.toLowerCase()] = v; });

      const text = await res.text();
      if (text.length > 5 * 1024 * 1024) {
        throw new Error('response body too large (>5MB)');
      }
      let body: any = text;
      if ((rawHeaders['content-type'] ?? '').includes('application/json')) {
        try { body = JSON.parse(text); } catch { /* keep raw */ }
      }

      const expected: number[] = Array.isArray(params.expected_status)
        ? params.expected_status
        : [];
      const ok = expected.length > 0
        ? expected.includes(res.status)
        : res.status >= 200 && res.status < 300;

      if (!ok) {
        throw new Error(`HTTP ${res.status}: ${typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200)}`);
      }

      return {
        outputs: { status: res.status, headers: rawHeaders, body, ok, latency_ms: Date.now() - t0 },
        summary: `${method} ${url} → ${res.status} (${Date.now() - t0}ms)`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 防 SSRF —— 禁掉 internal / loopback / link-local */
function isExternalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '0.0.0.0') return false;
    // IPv4 私网 / loopback
    const ipv4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4) {
      const [_, a, b] = ipv4;
      const aa = Number(a), bb = Number(b);
      if (aa === 10 || aa === 127) return false;
      if (aa === 172 && bb >= 16 && bb <= 31) return false;
      if (aa === 192 && bb === 168) return false;
      if (aa === 169 && bb === 254) return false; // link-local
    }
    // IPv6 loopback / link-local
    if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc00:') || host.startsWith('fd00:')) return false;
    // metadata service AWS
    if (host === '169.254.169.254') return false;
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}
