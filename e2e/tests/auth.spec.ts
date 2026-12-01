/**
 * auth.spec.ts — register → login → /me → /billing/balance
 *
 * Covers the full auth onboarding path:
 *   1. POST /auth/register via the registration form
 *   2. Land on /workstation (the post-register destination)
 *   3. Re-login via the login form on a fresh page
 *   4. GET /auth/me returns the same tenantId + email
 *   5. GET /billing/balance returns a credits number (>= 0)
 *
 * Each test uses its own unique email to keep parallel-friendly,
 * even though playwright.config.ts pins workers=1 today.
 */

import { expect, test } from './_fixtures';
import {
  API_BASE_URL,
  ACCESS_KEY,
  REFRESH_KEY,
  authHeaders,
  uniqueEmail,
} from './_helpers';

const PASSWORD = 'testpass1234';

test.describe('auth', () => {
  test('register form → /workstation → tokens persisted', async ({ page }) => {
    const email = uniqueEmail('auth-reg');

    await page.goto('/register');

    // Form fields use sr-only labels — type by role/placeholder.
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();

    await page.waitForURL('**/workstation', { timeout: 20_000 });

    // Tokens must be present in localStorage under the canonical keys.
    const access = await page.evaluate((k) => window.localStorage.getItem(k), ACCESS_KEY);
    const refresh = await page.evaluate((k) => window.localStorage.getItem(k), REFRESH_KEY);
    expect(access).toBeTruthy();
    expect(refresh).toBeTruthy();
  });

  test('login form (existing user) → /workstation', async ({ page, request }) => {
    const email = uniqueEmail('auth-login');

    // Provision the user via the API first so we exercise the login form,
    // not the register form, on this run.
    const reg = await request.post(`${API_BASE_URL}/api/v1/auth/register`, {
      data: { email, password: PASSWORD },
    });
    expect(reg.ok(), `register fixture failed: ${reg.status()}`).toBeTruthy();

    await page.goto('/login');
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();

    await page.waitForURL('**/workstation', { timeout: 20_000 });
    // Greeting strings vary by locale; just confirm we left /login.
    expect(page.url()).not.toContain('/login');
  });

  test('GET /auth/me echoes the registered email + tenantId', async ({ request }) => {
    const email = uniqueEmail('auth-me');

    const reg = await request.post(`${API_BASE_URL}/api/v1/auth/register`, {
      data: { email, password: PASSWORD },
    });
    expect(reg.status()).toBeLessThan(300);
    const tokens = (await reg.json()) as { accessToken: string };
    expect(tokens.accessToken).toBeTruthy();

    const me = await request.get(`${API_BASE_URL}/api/v1/auth/me`, {
      headers: authHeaders(tokens as any),
    });
    expect(me.status()).toBe(200);
    const body = (await me.json()) as {
      userId: string;
      tenantId: string;
      email: string;
    };
    expect(body.email).toBe(email);
    expect(body.tenantId).toMatch(/^[0-9a-f-]{8,}/i);
    expect(body.userId).toMatch(/^[0-9a-f-]{8,}/i);
  });

  test('GET /billing/balance returns a numeric credits balance', async ({ request }) => {
    const email = uniqueEmail('auth-balance');

    const reg = await request.post(`${API_BASE_URL}/api/v1/auth/register`, {
      data: { email, password: PASSWORD },
    });
    const tokens = (await reg.json()) as { accessToken: string };

    const bal = await request.get(`${API_BASE_URL}/api/v1/billing/balance`, {
      headers: authHeaders(tokens as any),
    });
    expect(bal.status()).toBe(200);
    const body = (await bal.json()) as { credits: number };
    expect(typeof body.credits).toBe('number');
    expect(body.credits).toBeGreaterThanOrEqual(0);
  });

  test('unauthenticated /billing/balance returns 401', async ({ request }) => {
    // Sanity guard so a regression that removes the JWT guard is caught.
    const res = await request.get(`${API_BASE_URL}/api/v1/billing/balance`);
    expect(res.status()).toBe(401);
  });

  test('register with malformed email returns 4xx (form stays on /register)', async ({ page }) => {
    await page.goto('/register');
    await page.locator('input[type=email]').fill('not-an-email');
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('button[type=submit]').click();
    // Browser-native validation may block submission, or server may 400.
    // Either way the form must remain on /register.
    await page.waitForTimeout(1_000);
    await expect(page).toHaveURL(/\/register\/?$/);
  });
});
