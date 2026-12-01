/**
 * Shared test helpers for the Neptune E2E suite.
 *
 * Kept tiny on purpose — specs are the source of truth for what's tested.
 * No external deps beyond @playwright/test.
 */

import type { Page, APIRequestContext } from '@playwright/test';

/* ─────────────────────────────  Constants  ───────────────────────────── */

export const WEB_BASE_URL = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
export const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:3001';

/** Explicit opt-in: these scenarios can start paid model/background work. */
export const ALLOW_MODEL_GENERATION = process.env.E2E_ALLOW_MODEL_GENERATION === '1';
export const MODEL_GENERATION_SKIP_REASON =
  'Requires E2E_ALLOW_MODEL_GENERATION=1 and an approved isolated model/data-provider setup';

if (ALLOW_MODEL_GENERATION) {
  for (const value of [WEB_BASE_URL, API_BASE_URL, process.env.E2E_BROWSER_API_BASE_URL].filter(Boolean) as string[]) {
    const url = new URL(value);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('Model-generating E2E tests are restricted to an isolated loopback web/API setup');
    }
  }
}

export const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'admin@neptune.local';
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'AdminNeptune2026!';

export const ACCESS_KEY = 'neptune.access_token';
export const REFRESH_KEY = 'neptune.refresh_token';

/* ────────────────────────────  Email helpers  ────────────────────────── */

/**
 * Builds an email that is guaranteed unique per run *and* per call.
 * The bucket prefix surfaces flow-level grouping in DB inspection.
 */
export function uniqueEmail(bucket = 'e2e'): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  return `qa-e2e-${bucket}-${ts}-${rand}@neptune.local`;
}

/* ────────────────────────────  Auth helpers  ─────────────────────────── */

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
}

/**
 * Hits the API directly to register a fresh user, then primes the page's
 * localStorage so the next `page.goto` lands authenticated. Faster and
 * less flaky than driving the registration form each time.
 */
export async function apiRegister(
  request: APIRequestContext,
  email: string,
  password = 'testpass1234',
  displayName?: string,
): Promise<AuthTokens> {
  const res = await request.post(`${API_BASE_URL}/api/v1/auth/register`, {
    data: { email, password, displayName },
  });
  if (!res.ok()) {
    const body = await res.text();
    throw new Error(`register failed (${res.status()}): ${body}`);
  }
  return (await res.json()) as AuthTokens;
}

export async function apiLogin(
  request: APIRequestContext,
  email: string,
  password: string,
): Promise<AuthTokens> {
  const res = await request.post(`${API_BASE_URL}/api/v1/auth/login`, {
    data: { email, password },
  });
  if (!res.ok()) {
    const body = await res.text();
    throw new Error(`login failed (${res.status()}): ${body}`);
  }
  return (await res.json()) as AuthTokens;
}

/**
 * Injects tokens into localStorage under the keys the web app expects.
 * Must be called *before* navigating to a protected page.
 */
export async function primeTokens(page: Page, tokens: AuthTokens): Promise<void> {
  // localStorage is origin-bound, so we need at least one navigation first.
  await page.goto('/');
  await page.evaluate(
    ({ access, refresh, accessKey, refreshKey }) => {
      window.localStorage.setItem(accessKey, access);
      if (refresh) window.localStorage.setItem(refreshKey, refresh);
    },
    {
      access: tokens.accessToken,
      refresh: tokens.refreshToken ?? '',
      accessKey: ACCESS_KEY,
      refreshKey: REFRESH_KEY,
    },
  );
}

/**
 * One-shot: register a fresh user via API, then prime tokens on the page.
 * Returns both the email + tokens so the spec can also assert on /me.
 */
export async function loginFreshUser(
  page: Page,
  request: APIRequestContext,
  bucket = 'e2e',
): Promise<{ email: string; tokens: AuthTokens }> {
  const email = uniqueEmail(bucket);
  const tokens = await apiRegister(request, email);
  await primeTokens(page, tokens);
  return { email, tokens };
}

/**
 * Logs the admin seed user in via API and primes tokens. Used by admin.spec.
 * If the admin user doesn't exist yet, surfaces a clear error.
 */
export async function loginAdmin(
  page: Page,
  request: APIRequestContext,
): Promise<AuthTokens> {
  const tokens = await apiLogin(request, ADMIN_EMAIL, ADMIN_PASSWORD);
  await primeTokens(page, tokens);
  return tokens;
}

/* ───────────────────────────  API helpers  ──────────────────────────── */

export function authHeaders(tokens: AuthTokens): Record<string, string> {
  return {
    Authorization: `Bearer ${tokens.accessToken}`,
    'Content-Type': 'application/json',
  };
}

/**
 * Polls the given URL until it returns 2xx or the timeout elapses.
 * Useful when navigating to a freshly-created entity whose page may
 * lag the API by a few hundred ms.
 */
export async function waitForApi(
  request: APIRequestContext,
  url: string,
  init: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<unknown> {
  const deadline = Date.now() + (init.timeoutMs ?? 15_000);
  let lastStatus = 0;
  while (Date.now() < deadline) {
    const res = await request.get(url, { headers: init.headers });
    lastStatus = res.status();
    if (res.ok()) return res.json();
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`waitForApi timed out (last status ${lastStatus}): ${url}`);
}
