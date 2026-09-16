import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'neptune:idempotent';

export interface IdempotentOptions {
  /**
   * TTL for the cached response. Accepts `Ns` / `Nm` / `Nh` / `Nd` shorthand
   * or raw milliseconds. Defaults to 24h to match SaaS retry semantics.
   */
  ttl?: string | number;
  /**
   * Logical endpoint label used as the second key column. Defaults to
   * `${ClassName}.${methodName}` when omitted (filled in by the interceptor).
   */
  endpoint?: string;
  /**
   * When true the response body is also stored (default). Set false for
   * very large bodies — only the status code + a 1-byte sentinel are cached.
   */
  storeBody?: boolean;
}

/**
 * @Idempotent() — marks a POST handler as deduplication-aware.
 *
 * Clients pass `Idempotency-Key: <opaque-string>` (≤ 200 chars). The first
 * request executes; concurrent / repeated requests with the same key + tenant
 * + endpoint receive the original status & body until the TTL expires.
 *
 * Quietly no-ops when the header is missing — opt-in safety on the client.
 */
export const Idempotent = (options: IdempotentOptions = {}) =>
  SetMetadata(IDEMPOTENT_KEY, { ttl: '24h', storeBody: true, ...options });

/** Default header name; uppercase + lowercase both accepted at runtime. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/** Parse `24h` / `15m` / `30s` / `7d` / raw ms → ms. */
export function parseTtlMs(input: string | number | undefined): number {
  const DEFAULT = 24 * 60 * 60 * 1000;
  if (input == null) return DEFAULT;
  if (typeof input === 'number') return input > 0 ? input : DEFAULT;
  const m = /^\s*(\d+)\s*(ms|s|m|h|d)?\s*$/i.exec(input);
  if (!m) return DEFAULT;
  const n = parseInt(m[1], 10);
  const unit = (m[2] ?? 'ms').toLowerCase();
  const mult: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return n * (mult[unit] ?? 1);
}
