import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { GatewayHttpService, type GatewayRequestInit } from '../modules/model-gateway/gateway-http.service';

/** Public content never inherits the administrator's private model origins. */
export async function requestPublicHttp(
  http: GatewayHttpService,
  rawUrl: string,
  init: Omit<GatewayRequestInit, 'query' | 'publicOnly' | 'redirect'> & { maxRedirects?: number } = {},
): Promise<Response> {
  const maxRedirects = init.maxRedirects ?? 0;
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 3) throw new BadRequestException('Invalid redirect limit');
  if (maxRedirects && !['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())) throw new BadRequestException('Only content reads may follow redirects');
  const timeoutMs = init.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new BadRequestException('Invalid HTTP timeout');
  const deadline = Date.now() + Math.min(timeoutMs, 300_000);
  let current = rawUrl;
  let headers = init.headers;
  for (let hop = 0; ; hop++) {
    let url: URL;
    try { url = new URL(current); } catch { throw new BadRequestException('Invalid public HTTP URL'); }
    if (url.username || url.password || url.hash) throw new BadRequestException('Public HTTP URL cannot contain credentials or fragments');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new BadGatewayException('Public HTTP request timed out');
    const response = await http.request(`${url.origin}${url.pathname}`, {
      ...init, headers, publicOnly: true, query: url.search, redirect: 'manual', timeoutMs: remaining,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (!location || hop >= maxRedirects) throw new BadGatewayException('Public HTTP redirects are not allowed or exceeded the limit');
    let target: URL;
    try { target = new URL(location, url); } catch { throw new BadGatewayException('Invalid public HTTP redirect'); }
    if (target.origin !== url.origin && headers) {
      // Do not forward credentials or vendor-specific API keys to another host.
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => ['accept', 'user-agent'].includes(name.toLowerCase())));
    }
    current = target.href;
  }
}

/** Enforce bytes while reading, including chunked responses without length. */
export async function readResponseBytes(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new BadRequestException('Invalid response size limit');
  const declaredSize = Number(response.headers.get('content-length'));
  if (declaredSize > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new BadGatewayException('Response exceeded the size limit');
  }
  const reader = response.body?.getReader();
  if (!reader) { signal?.throwIfAborted(); return Buffer.alloc(0); }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new BadGatewayException('Response exceeded the size limit');
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Response previews must stop reading rather than buffer an unbounded webhook
 * response. Receiving successful headers remains success even if its optional
 * diagnostic body cannot be read; callers decide that delivery policy. */
export async function readResponsePreview(response: Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) throw new BadRequestException('Invalid preview size limit');
  const reader = response.body?.getReader();
  if (!reader) { signal?.throwIfAborted(); return ''; }
  const chunks: Uint8Array[] = [];
  let remaining = maxBytes;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    while (remaining > 0) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      const part = value.subarray(0, remaining);
      chunks.push(part);
      remaining -= part.byteLength;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
