#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

/** Do not print response bodies: dependency errors may contain credentials. */
export async function probeHealth(url, mode = 'ready', { timeoutMs = 4_000, fetchImpl = fetch } = {}) {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) return { ok: false, reason: 'http_status' };
    if (mode === 'http') return { ok: true };
    const body = await response.json();
    const ok = mode === 'live' ? body?.status === 'live' : body?.ready === true;
    return ok ? { ok: true } : { ok: false, reason: 'not_ready' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] || 'ready';
  if (!['ready', 'live', 'http'].includes(mode)) {
    process.stderr.write('Unknown health check mode.\n');
    process.exitCode = 1;
  } else {
    const port = Number(process.env.API_PORT || 3001);
    const url = process.argv[3] || `http://127.0.0.1:${port}/api/v1/health/${mode}`;
    const result = await probeHealth(url, mode);
    if (!result.ok) process.stderr.write(`Health check failed: ${result.reason}.\n`);
    process.exitCode = result.ok ? 0 : 1;
  }
}
