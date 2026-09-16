import { defineConfig } from '@playwright/test';

/**
 * Playwright config for Neptune.AI E2E suite.
 *
 * Core browser flows:
 *   - auth.spec.ts                — register → login → me → balance
 *   - agent-chat.spec.ts          — /chat → send message → SSE event
 *   - opportunity-finder.spec.ts  — /opportunity-finder/new → create → /scans/:id
 *   - listing-studio.spec.ts      — /listing-studio → new draft → audit
 *   - admin.spec.ts               — /settings/admin renders + admin/kpi 200
 *   - report-export.spec.ts       — chat report PDF download and mobile menu
 *
 * Conventions:
 *   - Web baseURL:   http://localhost:3000  (WEB_BASE_URL override)
 *   - API base URL:  http://localhost:3001  (API_BASE_URL override)
 *   - Admin seed:    admin@neptune.local / AdminNeptune2026!
 */

const WEB_BASE_URL = process.env.WEB_BASE_URL ?? 'http://localhost:3000';
const API_BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:3001';

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB_BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    // Stash API base URL so specs can hit the NestJS API directly when needed.
    extraHTTPHeaders: {
      'x-e2e-suite': 'neptune-playwright',
    },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        channel: process.env.E2E_BROWSER_CHANNEL || undefined,
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  metadata: {
    webBaseUrl: WEB_BASE_URL,
    apiBaseUrl: API_BASE_URL,
  },
});
