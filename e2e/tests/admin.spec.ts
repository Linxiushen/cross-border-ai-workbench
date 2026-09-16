/**
 * admin.spec.ts — login admin → /settings/admin renders + /admin/kpi returns 200
 *
 * Requires the seeded admin user (admin@neptune.local / AdminNeptune2026!) to
 * exist with ADMIN_EMAILS containing that address. If the seed is missing, the
 * first test surfaces a clear skip reason instead of silently failing.
 *
 * Covers:
 *   - login → /settings/admin renders the admin shell ("Admin · 平台运营")
 *   - GET /admin/kpi returns 200 with a credible payload shape
 *   - A non-admin user is forbidden from /admin/kpi (defense in depth)
 */

import { expect, test } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  API_BASE_URL,
  authHeaders,
  loginAdmin,
  loginFreshUser,
} from './_helpers';

async function adminSeeded(request: import('@playwright/test').APIRequestContext): Promise<boolean> {
  const res = await request.post(`${API_BASE_URL}/api/v1/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  if (res.status() === 401) return false;
  if (!res.ok()) throw new Error(`admin seed check failed: HTTP ${res.status()}`);
  return true;
}

test.describe('admin', () => {
  test('admin can login and see the admin shell on /settings/admin', async ({
    page,
    request,
  }) => {
    if (!(await adminSeeded(request))) {
      test.skip(true, `admin seed missing — set up ${ADMIN_EMAIL} via prisma seed`);
      return;
    }

    await loginAdmin(page, request);
    await page.goto('/settings/admin');

    // The admin page shows "Admin · 平台运营" when the user has access,
    // or a forbidden card otherwise. Assert on the success copy.
    await expect(
      page.getByText(/Admin\s*·\s*平台运营|Admin Console/i).first(),
    ).toBeVisible({ timeout: 20_000 });

    // The localized tab row should be visible.
    await expect(page.getByRole('button', { name: '成本', exact: true })).toBeVisible({ timeout: 10_000 });
  });

  test('GET /admin/kpi returns 200 for the seeded admin', async ({ request }) => {
    if (!(await adminSeeded(request))) {
      test.skip(true, `admin seed missing — set up ${ADMIN_EMAIL} via prisma seed`);
      return;
    }

    const login = await request.post(`${API_BASE_URL}/api/v1/auth/login`, {
      data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.ok()).toBeTruthy();
    const tokens = (await login.json()) as { accessToken: string };

    const kpi = await request.get(`${API_BASE_URL}/api/v1/admin/kpi`, {
      headers: authHeaders(tokens as any),
    });
    expect(kpi.status()).toBe(200);

    const body = (await kpi.json()) as Record<string, unknown>;
    expect(body && typeof body === 'object').toBeTruthy();
    // Don't pin specific keys — schema evolves. Just confirm it's a non-empty object.
    expect(Object.keys(body).length).toBeGreaterThan(0);
  });

  test('non-admin user is rejected by /admin/kpi (403)', async ({ page, request }) => {
    // Fresh user → fresh tenant, definitely not in ADMIN_EMAILS.
    const { tokens } = await loginFreshUser(page, request, 'admin-deny');

    const res = await request.get(`${API_BASE_URL}/api/v1/admin/kpi`, {
      headers: authHeaders(tokens),
    });
    // Implementations differ between 401 and 403 for missing admin role.
    expect([401, 403]).toContain(res.status());
  });

  test('non-admin /settings/admin shows the forbidden card', async ({
    page,
    request,
  }) => {
    await loginFreshUser(page, request, 'admin-fbd');
    await page.goto('/settings/admin');

    // The page short-circuits to a friendly copy block when the admin probe
    // hits 401/403. Assert on the ADMIN_EMAILS hint string.
    await expect(
      page.getByText(/ADMIN_EMAILS|admin 权限|admin only|该面板需要/i).first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test('GET /admin/kpi without a token returns 401', async ({ request }) => {
    const res = await request.get(`${API_BASE_URL}/api/v1/admin/kpi`);
    expect(res.status()).toBe(401);
  });
});
