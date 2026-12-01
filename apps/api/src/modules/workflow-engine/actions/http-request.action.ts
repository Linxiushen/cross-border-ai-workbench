import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { GatewayHttpService } from '../../model-gateway/gateway-http.service';
import { readResponseBytes, requestPublicHttp } from '../../../common/public-http';
import { WorkflowError } from '../retry/errors';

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
  constructor(private readonly http: GatewayHttpService) {}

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

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    ctx.signal?.throwIfAborted();
    const method = String(params.method ?? 'GET').toUpperCase();
    const url = String(params.url ?? '');
    if (!url) throw new Error('url required');
    if (!['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'].includes(method)) throw new WorkflowError('validation', 'Unsupported HTTP method');
    const seconds = Number(params.timeout_sec ?? 30);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new WorkflowError('validation', 'HTTP timeout must be positive');
    const timeoutMs = Math.min(seconds * 1000, 60_000);
    if (params.headers != null && (typeof params.headers !== 'object' || Array.isArray(params.headers))) throw new WorkflowError('validation', 'HTTP headers must be an object');
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(params.headers ?? {})) {
      if (typeof value !== 'string' || /[\r\n]/.test(key + value)) throw new WorkflowError('validation', 'Invalid HTTP headers');
      if (['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'proxy-authorization'].includes(key.toLowerCase())) throw new WorkflowError('validation', 'Transport-managed HTTP header is not allowed');
      headers[key.toLowerCase()] = value;
    }
    headers['user-agent'] ??= 'Neptune-Workflow/1.0';
    const hasBody = params.body !== undefined && params.body !== null;
    if (hasBody && ['GET', 'HEAD'].includes(method)) throw new WorkflowError('validation', 'GET/HEAD cannot include a request body');
    if (hasBody) headers['content-type'] ??= 'application/json';
    const requestBody = hasBody ? (typeof params.body === 'string' ? params.body : JSON.stringify(params.body)) : undefined;
    if (requestBody !== undefined && Buffer.byteLength(requestBody) > 5 * 1024 * 1024) throw new WorkflowError('validation', 'HTTP request body exceeded 5 MiB');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, ctrl.signal]) : ctrl.signal;
    const t0 = Date.now();
    try {
      const res = await requestPublicHttp(this.http, url, {
        method,
        headers,
        body: requestBody,
        signal, timeoutMs, maxResponseBytes: 5 * 1024 * 1024,
      });
      const rawHeaders: Record<string, string> = {};
      res.headers.forEach((v, k) => { rawHeaders[k.toLowerCase()] = v; });

      const text = (await readResponseBytes(res, 5 * 1024 * 1024, signal)).toString('utf8');
      let body: any = text;
      if (/\bapplication\/(?:[\w.-]+\+)?json\b/i.test(rawHeaders['content-type'] ?? '')) {
        try { body = JSON.parse(text); } catch { /* keep raw */ }
      }

      const expected: number[] = Array.isArray(params.expected_status)
        ? params.expected_status
        : [];
      const ok = expected.length > 0
        ? expected.includes(res.status)
        : res.status >= 200 && res.status < 300;

      if (!ok) {
        throw new WorkflowError(res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'upstream_5xx' : 'upstream_4xx', `HTTP ${res.status}`, { details: { status: res.status } });
      }

      return {
        outputs: { status: res.status, headers: rawHeaders, body, ok, latency_ms: Date.now() - t0 },
        summary: `${method} → HTTP ${res.status} (${Date.now() - t0}ms)`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
