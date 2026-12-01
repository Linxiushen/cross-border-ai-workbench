import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

export interface GatewayRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Public content fetches must never inherit private model gateway allowlists. */
  publicOnly?: boolean;
  /** Explicit media downloads may raise the default 16 MiB cap, up to 128 MiB. */
  maxResponseBytes?: number;
  /** Callers handling redirects must revalidate every hop. Default is reject. */
  redirect?: 'error' | 'manual';
  /** Runtime arguments only; configured base URLs still cannot contain query/credentials. */
  query?: Record<string, string> | URLSearchParams | string;
}

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export function isPublicGatewayAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  // Only global unicast; excludes mapped IPv4, loopback, ULA, link-local and multicast.
  if (isIP(address) !== 6) return false;
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  return /^[23][a-f\d]{3}:/i.test(canonical) && !/^2001:db8:/i.test(canonical);
}

function allowedOrigins(): Set<string> {
  const entries = (process.env.MODEL_GATEWAY_ALLOWED_ORIGINS || '').split(/[\s,]+/).filter(Boolean);
  return new Set(entries.flatMap((entry) => {
    try {
      const url = new URL(entry);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password &&
        url.pathname === '/' && !url.search && !url.hash ? [url.origin] : [];
    } catch { return []; }
  }));
}

/** Connects to the vetted IP while preserving Host/SNI, so a second DNS answer cannot rebind. */
@Injectable()
export class GatewayHttpService {
  validateUrl(raw: string, publicOnly = false): URL {
    let url: URL;
    try { url = new URL(raw); } catch { throw new BadRequestException('Gateway URL must be a valid http(s) URL'); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new BadRequestException('Gateway URL must use http(s) without embedded credentials, query or fragment');
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && !isPublicGatewayAddress(host) && (publicOnly || !allowedOrigins().has(url.origin))) {
      throw new BadRequestException('Private gateway origin must be explicitly configured by the deployment administrator');
    }
    return url;
  }

  async request(raw: string, init: GatewayRequestInit = {}): Promise<Response> {
    const url = this.validateUrl(raw, init.publicOnly);
    const maxResponseBytes = init.maxResponseBytes ?? MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 128 * 1024 * 1024) {
      throw new BadRequestException('Gateway response size limit is invalid');
    }
    if (init.query) {
      const query = typeof init.query === 'string' ? new URLSearchParams(init.query) : init.query;
      const entries = query instanceof URLSearchParams ? [...query.entries()] : Object.entries(query);
      if (entries.length > 100 || entries.some(([key, value]) => typeof value !== 'string' || key.length > 256 || /[\x00-\x1f\x7f]/.test(key + value))) {
        throw new BadRequestException('Gateway query parameters are invalid');
      }
      if (typeof init.query === 'string') url.search = init.query;
      else for (const [key, value] of entries) url.searchParams.append(key, value);
      if (Buffer.byteLength(url.search) > 16 * 1024) throw new BadRequestException('Gateway query parameters exceeded the size limit');
    }
    const ctrl = new AbortController();
    const abort = () => ctrl.abort(init.signal?.reason ?? new Error('Gateway request cancelled'));
    if (init.signal?.aborted) abort();
    else init.signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => ctrl.abort(new Error('Gateway request timed out')), Math.min(init.timeoutMs ?? 120_000, 300_000));
    timeout.unref();
    const cleanup = () => { clearTimeout(timeout); init.signal?.removeEventListener('abort', abort); };
    try {
      ctrl.signal.throwIfAborted();
      const hostname = url.hostname.replace(/^\[|\]$/g, '');
      let abortDns: (() => void) | undefined;
      const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => {
          abortDns = () => reject(ctrl.signal.reason);
          ctrl.signal.addEventListener('abort', abortDns, { once: true });
        }),
      ]).finally(() => { if (abortDns) ctrl.signal.removeEventListener('abort', abortDns); });
      ctrl.signal.throwIfAborted();
      if (!addresses.length || ((init.publicOnly || !allowedOrigins().has(url.origin)) && addresses.some((entry) => !isPublicGatewayAddress(entry.address)))) {
        throw new BadRequestException('Gateway DNS resolved to a private or reserved address');
      }
      const pinned = addresses[0];
      const start = url.protocol === 'https:' ? httpsRequest : httpRequest;
      return await new Promise<Response>((resolve, reject) => {
        const req = start(url, {
          method: init.method ?? 'GET',
          headers: { ...init.headers, 'accept-encoding': 'identity' },
          signal: ctrl.signal,
          agent: false,
          maxHeaderSize: 16 * 1024,
          lookup: ((_host: string, options: any, callback: any) => {
            if (options?.all) callback(null, [pinned]);
            else callback(null, pinned.address, pinned.family);
          }) as any,
        }, (incoming) => {
          const status = incoming.statusCode ?? 502;
          // Node accepts three-digit extension status codes; WHATWG Response
          // does not. Reject before constructing it inside this event callback,
          // where a thrown RangeError would escape the request promise.
          if (status < 200 || status > 599) {
            incoming.destroy();
            cleanup();
            reject(new BadGatewayException('Gateway returned an invalid HTTP status'));
            return;
          }
          if (status >= 300 && status < 400 && status !== 304 && init.redirect !== 'manual') {
            incoming.destroy();
            cleanup();
            reject(new BadGatewayException('Gateway redirects are not allowed; configure the final API base URL'));
            return;
          }
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (value !== undefined && !['transfer-encoding', 'connection'].includes(name)) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
          }
          if (Number(headers.get('content-length') || 0) > maxResponseBytes) {
            incoming.destroy();
            cleanup();
            reject(new BadGatewayException('Gateway response exceeded the size limit'));
            return;
          }
          incoming.on('end', cleanup);
          incoming.on('close', cleanup);
          const noBody = init.method === 'HEAD' || [204, 205, 304].includes(status);
          if (noBody) { incoming.resume(); resolve(new Response(null, { status, headers })); return; }
          let received = 0;
          let cancelled = false;
          let closed = false;
          const iterator = incoming[Symbol.asyncIterator]();
          // Readable.toWeb can enqueue after cancel on Node 22 when a gateway
          // ends and the SSE consumer exits in the same tick. Own the bridge
          // lifecycle so a cancelled controller is never touched again.
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const chunk = await iterator.next();
                if (cancelled || closed) return;
                if (chunk.done) { closed = true; controller.close(); cleanup(); return; }
                received += chunk.value.length;
                if (received > maxResponseBytes) {
                  closed = true;
                  controller.error(new Error('Gateway response exceeded the size limit'));
                  incoming.destroy();
                  cleanup();
                  return;
                }
                controller.enqueue(new Uint8Array(chunk.value));
              } catch (error) {
                if (!cancelled && !closed) { closed = true; controller.error(error); }
                cleanup();
              }
            },
            cancel() { cancelled = true; incoming.destroy(); cleanup(); },
          });
          resolve(new Response(body, { status, headers }));
        });
        req.on('error', (error) => { cleanup(); reject(error); });
        if (init.body !== undefined) req.write(init.body);
        req.end();
      });
    } catch (error) {
      cleanup();
      throw error;
    }
  }
}
