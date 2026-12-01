/**
 * opportunity-finder.spec.ts — /opportunity-finder/new → create scan → /scans/:id
 *
 * The 4-step wizard:
 *   step 1 — seed (keyword OR category)
 *   step 2 — marketplace + max ASINs
 *   step 3 — filters (price / BSR / reviews / rating)
 *   step 4 — preview, then "开始扫描"
 *
 * Two parallel verification strategies:
 *   - UI:  walk the wizard, click "开始扫描", assert URL = /opportunity-finder/scans/:id
 *   - API: POST /opportunity-finder/scans directly, then GET it back
 *     to make sure the controller contract is intact (tenant-scoped).
 */

import { expect, test, type Page } from './_fixtures';
import {
  API_BASE_URL,
  ALLOW_MODEL_GENERATION,
  MODEL_GENERATION_SKIP_REASON,
  authHeaders,
  loginFreshUser,
  waitForApi,
} from './_helpers';

/* ─────────────────────────  Wizard walkthrough  ──────────────────────── */

async function fillStep1(page: Page, keyword: string): Promise<void> {
  // Step 1 ships with seedKind=keyword by default — just fill the input.
  await page.locator('input').first().fill(keyword);
  await page.getByRole('button', { name: /下一步|Next/i }).click();
}

async function fillStep2(page: Page): Promise<void> {
  // Marketplace defaults to US, max ASINs defaults to 60. Just advance.
  await page.getByRole('button', { name: /下一步|Next/i }).click();
}

async function fillStep3(page: Page): Promise<void> {
  // All filters optional — advance.
  await page.getByRole('button', { name: /下一步|Next/i }).click();
}

async function submitStep4(page: Page): Promise<void> {
  // Final step button copy: "开始扫描 ✓"
  const submit = page.getByRole('button', { name: /开始扫描|Start scan/i });
  await expect(submit).toBeVisible({ timeout: 10_000 });
  await submit.click();
}

/* ───────────────────────────────  Tests  ─────────────────────────────── */

test.describe('opportunity finder', () => {
  test.skip(!ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON);
  test('UI wizard creates a scan and lands on /scans/:id', async ({
    page,
    request,
  }) => {
    await loginFreshUser(page, request, 'opp-ui');
    await page.goto('/opportunity-finder/new');

    // Wait for the wizard shell.
    await expect(page.getByText(/种子|Seed/i).first()).toBeVisible({ timeout: 15_000 });

    await fillStep1(page, 'wireless earbuds');
    await fillStep2(page);
    await fillStep3(page);
    await submitStep4(page);

    // Should redirect to /opportunity-finder/scans/<uuid>.
    await page.waitForURL(/\/opportunity-finder\/scans\/[0-9a-f-]{8,}/i, {
      timeout: 30_000,
    });
    expect(page.url()).toMatch(/\/opportunity-finder\/scans\//);
  });

  test('API: POST /opportunity-finder/scans returns 2xx + id', async ({
    page,
    request,
  }) => {
    const { tokens } = await loginFreshUser(page, request, 'opp-api');

    const res = await request.post(
      `${API_BASE_URL}/api/v1/opportunity-finder/scans`,
      {
        headers: authHeaders(tokens),
        data: {
          seedQuery: 'wireless earbuds',
          marketplace: 'US',
          filters: { maxAsins: 30 },
        },
      },
    );
    // Controllers under active dev sometimes return 200 or 201 — accept both.
    expect([200, 201]).toContain(res.status());

    const body = (await res.json()) as { scan?: { id: string }; id?: string };
    const scanId = body.scan?.id ?? body.id;
    expect(scanId, 'response must contain scan id').toBeTruthy();

    // The detail endpoint should be reachable with the same tenant token.
    await waitForApi(
      request,
      `${API_BASE_URL}/api/v1/opportunity-finder/scans/${scanId}`,
      { headers: authHeaders(tokens), timeoutMs: 15_000 },
    );
  });

  test('scan detail page renders for a freshly created scan', async ({
    page,
    request,
  }) => {
    const { tokens } = await loginFreshUser(page, request, 'opp-detail');

    const res = await request.post(
      `${API_BASE_URL}/api/v1/opportunity-finder/scans`,
      {
        headers: authHeaders(tokens),
        data: {
          seedQuery: 'reusable water bottle',
          marketplace: 'US',
          filters: { maxAsins: 20 },
        },
      },
    );
    expect([200, 201]).toContain(res.status());
    const body = (await res.json()) as { scan?: { id: string }; id?: string };
    const scanId = body.scan?.id ?? body.id;
    expect(scanId).toBeTruthy();

    await page.goto(`/opportunity-finder/scans/${scanId}`);

    // The page must show this scan, not just a shell with a matching URL.
    expect(page.url()).toContain(`/opportunity-finder/scans/${scanId}`);
    await expect(page.getByRole('heading', { name: 'reusable water bottle' })).toBeVisible();
  });

  test('cross-tenant access to a scan is forbidden', async ({ page, request }) => {
    // Tenant A creates a scan.
    const a = await loginFreshUser(page, request, 'opp-tenant-a');
    const created = await request.post(
      `${API_BASE_URL}/api/v1/opportunity-finder/scans`,
      {
        headers: authHeaders(a.tokens),
        data: {
          seedQuery: 'tenant a only',
          marketplace: 'US',
          filters: { maxAsins: 10 },
        },
      },
    );
    const body = (await created.json()) as { scan?: { id: string }; id?: string };
    expect(created.status()).toBe(201);
    const scanId = body.scan?.id ?? body.id;
    expect(scanId).toBeTruthy();

    // Tenant B (separate fresh user → separate tenant) tries to read it.
    const b = await loginFreshUser(page, request, 'opp-tenant-b');
    const res = await request.get(
      `${API_BASE_URL}/api/v1/opportunity-finder/scans/${scanId}`,
      { headers: authHeaders(b.tokens) },
    );
    // Must be 403 or 404 — never 200 with the other tenant's data.
    expect([403, 404]).toContain(res.status());
  });
});
