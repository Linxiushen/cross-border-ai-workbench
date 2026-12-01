import { expect, test, type Page } from '@playwright/test';

async function studioFixture(page: Page, initialStatus: 'online' | 'offline') {
  const fixture = {
    status: initialStatus,
    gate: undefined as Promise<void> | undefined,
    documents: 0,
    unexpected: [] as string[],
  };
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const claims = btoa(JSON.stringify({ sub: 'canvas-tester', tenant_id: 'canvas-test' }));
    localStorage.setItem('neptune.access_token', `e30.${claims}.unsigned-test-fixture`);
  });
  await page.route('**/api/v1/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const responses: Record<string, unknown> = {
      '/auth/me': { userId: 'canvas-tester', tenantId: 'canvas-test', email: 'canvas@example.test', isAdmin: false },
      '/billing/balance': { credits: 0 },
      '/branding/public': { isDefault: true },
      '/branding/mine': { isDefault: true },
      '/notifications/unread-count': { count: 0 },
      '/information/digest': { items: [], sourceCount: 0, failedSources: 0 },
    };
    if (request.method() === 'GET' && Object.hasOwn(responses, path)) return route.fulfill({ json: responses[path] });
    if (request.method() === 'GET' && path === '/notifications/stream') return route.fulfill({ status: 204 });
    if (request.method() === 'POST' && ['/attribution/track', '/flags/evaluate'].includes(path)) return route.fulfill({ json: {} });
    fixture.unexpected.push(`${request.method()} ${path}`);
    return route.abort();
  });
  await page.route('**/api/genscape/status', async (route) => {
    await fixture.gate;
    await route.fulfill({ json: { status: fixture.status } });
  });
  await page.route((url) => url.pathname === '/canvas', (route) => {
    expect(route.request().resourceType()).toBe('document');
    expect(new URL(route.request().url()).origin).not.toBe(new URL(page.url()).origin);
    fixture.documents++;
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><label>画布草稿<input></label>' });
  });
  return fixture;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`GenScape Studio at ${viewport.width}px`, () => {
    test.use({ viewport });

    test('a connection check, outage and recovery preserve an in-progress canvas', async ({ page }) => {
      const fixture = await studioFixture(page, 'online');
      await page.goto('/studio');
      const studio = page.getByRole('main', { name: 'GenScape 创作工作台' });
      const status = studio.getByRole('status');
      const entry = studio.frameLocator('iframe').getByLabel('画布草稿');
      const reload = studio.getByRole('button', { name: '重新加载画布' });
      const draft = '保留这个尚未提交的制作方案';
      await entry.fill(draft);
      expect(fixture.documents).toBe(1);

      let release!: () => void;
      fixture.gate = new Promise<void>((resolve) => { release = resolve; });
      fixture.status = 'offline';
      await studio.getByRole('button', { name: '检查连接' }).click();
      await expect(status).toContainText('检查连接中');
      await expect(entry).toHaveValue(draft);
      release();
      await expect(status).toContainText('服务未连接');
      await expect(entry).toHaveValue(draft);
      await expect(reload).toBeDisabled();

      fixture.status = 'online';
      await expect(status).toContainText('服务在线');
      await expect(entry).toHaveValue(draft);
      expect(fixture.documents).toBe(1);
      await reload.click();
      await expect(entry).toHaveValue('');
      expect(fixture.documents).toBe(2);
      expect(fixture.unexpected).toEqual([]);
    });

    test('a late-starting canvas opens automatically within the viewport', async ({ page }) => {
      const fixture = await studioFixture(page, 'offline');
      await page.goto('/studio');
      const studio = page.getByRole('main', { name: 'GenScape 创作工作台' });
      await expect(studio.getByRole('heading', { name: 'GenScape 暂未连接' })).toBeVisible();
      await expect(studio.locator('iframe')).toHaveCount(0);

      fixture.status = 'online';
      await expect(studio.frameLocator('iframe').getByLabel('画布草稿')).toBeVisible();
      expect(fixture.documents).toBe(1);
      const box = await studio.locator('iframe').boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(box!.height).toBeGreaterThan(viewport.height / 2);
      expect(fixture.unexpected).toEqual([]);
    });
  });
}
