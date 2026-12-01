import { test as base, expect } from '@playwright/test';
import { API_BASE_URL, WEB_BASE_URL } from './_helpers';

/**
 * Keep the production web server intact while targeting an isolated test API.
 * APIRequestContext calls already use API_BASE_URL; this rewrites browser calls
 * that were compiled with the web deployment's public API origin.
 */
export const test = base.extend<{ isolatedApiRouting: void }>({
  isolatedApiRouting: [async ({ page }, use) => {
    const browserApi = new URL(process.env.E2E_BROWSER_API_BASE_URL ?? 'http://localhost:3001');
    const web = new URL(WEB_BASE_URL);
    const targetApi = new URL(API_BASE_URL);
    if (browserApi.origin !== targetApi.origin || web.origin !== targetApi.origin) {
      await page.route('**/api/v1/**', async (route) => {
        const url = new URL(route.request().url());
        if (![browserApi.origin, web.origin].includes(url.origin)) return route.continue();
        url.protocol = targetApi.protocol;
        url.host = targetApi.host;
        await route.continue({ url: url.toString() });
      });
    }
    await use();
  }, { auto: true }],
});

export { expect };
export type { Page } from '@playwright/test';
