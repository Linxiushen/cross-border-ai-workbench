/**
 * listing-studio.spec.ts — /listing-studio draft creation and audit prerequisites
 *
 * The Listing Studio is a tri-pane page:
 *   LEFT:  create-draft form + drafts rail
 *   MID:   selected draft detail + generate/audit/publish actions
 *   RIGHT: latest version + audit report (cosmoScore, recommendations)
 *
 * Two paths:
 *   - UI: create a draft and confirm it appears in the rail.
 *   - API: create/list drafts and verify audit prerequisites and tenant scoping.
 *
 * Generate depends on an external LLM, so this suite verifies the explicit
 * error for an audit before a draft version exists.
 */

import { expect, test } from './_fixtures';
import {
  API_BASE_URL,
  authHeaders,
  loginFreshUser,
} from './_helpers';

test.describe('listing studio', () => {
  test('page mounts and shows the new-draft form', async ({ page, request }) => {
    await loginFreshUser(page, request, 'ls-mount');
    await page.goto('/listing-studio');

    await expect(page.getByRole('heading', { name: '生成新 Listing 草稿' })).toBeVisible();
    await expect(page.getByLabel(/种子关键词/)).toBeEditable();
    await expect(page.getByLabel(/产品卖点/)).toBeEditable();
  });

  test('UI: fill form → 创建 → new draft appears in the rail', async ({
    page,
    request,
  }) => {
    const { tokens } = await loginFreshUser(page, request, 'ls-ui');
    await page.goto('/listing-studio');

    await page.getByLabel(/ASIN（可选/).fill('B0E2EQA001');
    await page.getByLabel(/种子关键词/).fill('wireless earbuds, noise canceling, bluetooth 5.3');
    await page.getByLabel(/产品卖点/).fill('40h battery life\nIPX5 sweat resistance\nActive noise cancellation');

    const createdResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/v1/listing/studio/drafts' &&
      response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '+ 创建草稿', exact: true }).click();
    const created = await createdResponse;
    expect(created.status()).toBe(201);
    const draft = await created.json();
    expect(draft.asin).toBe('B0E2EQA001');
    expect(draft.seedKeywords).toEqual(['wireless earbuds', 'noise canceling', 'bluetooth 5.3']);
    await expect(page.getByRole('button', { name: /B0E2EQA001/ })).toBeVisible();

    const persisted = await request.get(`${API_BASE_URL}/api/v1/listing/studio/drafts/${draft.id}`, {
      headers: authHeaders(tokens),
    });
    expect(persisted.status()).toBe(200);
    expect((await persisted.json()).draft.asin).toBe('B0E2EQA001');
  });

  test('API: audit requires a generated draft version', async ({
    page,
    request,
  }) => {
    const { tokens } = await loginFreshUser(page, request, 'ls-api');

    const draftRes = await request.post(`${API_BASE_URL}/api/v1/listing/studio/drafts`, {
      headers: authHeaders(tokens),
      data: {
        marketplace: 'US',
        seedKeywords: ['wireless earbuds', 'bluetooth 5.3'],
        productFeatures: [
          '40h battery life',
          'IPX5 sweat resistance',
          'Active noise cancellation',
        ],
        brand: 'NeptuneTest',
        category: 'electronics',
      },
    });
    expect([200, 201]).toContain(draftRes.status());
    const draft = (await draftRes.json()) as { id: string };
    expect(draft.id).toBeTruthy();

    // A fresh draft has no version to audit; this is a documented prerequisite.
    const auditRes = await request.post(
      `${API_BASE_URL}/api/v1/listing/studio/drafts/${draft.id}/audit`,
      { headers: authHeaders(tokens), data: {} },
    );
    expect(auditRes.status()).toBe(400);
    expect(await auditRes.text()).toContain('draft has no generated version yet');
  });

  test('GET /listing/studio/drafts only returns the current tenant\'s drafts', async ({
    page,
    request,
  }) => {
    // Tenant A creates a draft.
    const a = await loginFreshUser(page, request, 'ls-tenant-a');
    const created = await request.post(`${API_BASE_URL}/api/v1/listing/studio/drafts`, {
      headers: authHeaders(a.tokens),
      data: {
        marketplace: 'US',
        seedKeywords: ['tenant a only'],
        productFeatures: ['x'],
      },
    });
    expect([200, 201]).toContain(created.status());
    const draftA = (await created.json()) as { id: string };

    // Tenant B lists drafts — must not see tenant A's draft id.
    const b = await loginFreshUser(page, request, 'ls-tenant-b');
    const list = await request.get(
      `${API_BASE_URL}/api/v1/listing/studio/drafts?limit=50`,
      { headers: authHeaders(b.tokens) },
    );
    expect(list.status()).toBe(200);
    const body = (await list.json()) as { items: Array<{ id: string }> };
    const ids = body.items.map((it) => it.id);
    expect(ids).not.toContain(draftA.id);
  });

  test('cross-tenant audit of someone else\'s draft is blocked', async ({
    page,
    request,
  }) => {
    const a = await loginFreshUser(page, request, 'ls-audit-a');
    const created = await request.post(`${API_BASE_URL}/api/v1/listing/studio/drafts`, {
      headers: authHeaders(a.tokens),
      data: {
        marketplace: 'US',
        seedKeywords: ['only mine'],
        productFeatures: ['x'],
      },
    });
    const draft = (await created.json()) as { id: string };
    expect(created.status()).toBe(201);
    expect(draft.id).toBeTruthy();

    const b = await loginFreshUser(page, request, 'ls-audit-b');
    const res = await request.post(
      `${API_BASE_URL}/api/v1/listing/studio/drafts/${draft.id}/audit`,
      { headers: authHeaders(b.tokens), data: {} },
    );
    expect([403, 404]).toContain(res.status());
  });
});
