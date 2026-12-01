import { readFile } from 'node:fs/promises';
import { expect, test } from './_fixtures';
import { ACCESS_KEY } from './_helpers';

const report = [
  '# 市场调研报告',
  '',
  '这是一段用于验证中文字体、段落与文件下载的测试内容。',
  '',
  '| 产品 | 价格 | 结论 |',
  '| --- | ---: | --- |',
  '| 无线耳机 | $29.99 | 需求稳定 |',
  '| 旅行收纳包 | $18.50 | 值得继续调研 |',
  '',
  '## 下一步',
  '1. 核对竞品销量。',
  '2. 评估物流成本。',
].join('\n');

test('completed assistant report exports a nonempty PDF on desktop and fits mobile', async ({ page }) => {
  // This is a browser/PDF regression with fully isolated identity and content.
  // Authentication, persistence, and permissions are exercised by other specs.
  const conversationId = '1a9f1d3e-6e0d-4b7f-8e24-88f96d3a0914';
  const messageId = '3b632983-f1da-4d3e-bdd2-1dcb18f3034c';
  const fixtures = new Map<string, unknown>([
    ['/auth/me', { userId: '8fe24740-8ecf-4ff2-ae05-1af9e17b52ee', tenantId: 'fc7bb923-172a-4a84-a980-6589553d9f38', email: 'qa-pdf@example.test', isAdmin: false }],
    ['/billing/balance', { credits: 5000 }],
    ['/branding/mine', { isDefault: true }],
    ['/branding/public', { isDefault: true }],
    ['/notifications/unread-count', { count: 0 }],
    ['/model-gateway/connections', []],
    ['/agent/capabilities', {
      profiles: [{
        id: 'general', name: '通用 Agent', description: '通用任务处理', icon: 'bot',
        modelRequirements: { toolCalling: false, vision: false }, toolNames: [],
        supportsExternalTools: false, maxSteps: 8, availableToolNames: [], source: 'builtin',
        license: 'internal', readiness: 'ready', missingDependencies: [],
      }],
      skills: [], tools: [],
    }],
    ['/agent/conversations', [{ id: conversationId, title: '导出测试报告', lastMessageAt: null, pinned: false }]],
    [`/agent/conversations/${conversationId}/messages`, [{ id: messageId, role: 'assistant', content: { text: report } }]],
    [`/agent/conversations/${conversationId}/forks`, []],
    [`/agent/conversations/${conversationId}/approvals`, []],
  ]);
  const seenApis = new Set<string>();
  const unexpectedApis: string[] = [];
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, 'qa-pdf-browser-fixture');
  }, ACCESS_KEY);
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const method = route.request().method();
    seenApis.add(`${method} ${path}`);
    if (method === 'GET' && fixtures.has(path)) return route.fulfill({ json: fixtures.get(path) });
    if (method === 'GET' && path === '/notifications/stream') return route.fulfill({ status: 204 });
    if (method === 'POST' && ['/attribution/track', '/flags/evaluate'].includes(path)) {
      return route.fulfill({ json: {} });
    }
    // Never let fixture IDs or synthetic credentials reach a real API.
    unexpectedApis.push(`${method} ${path}`);
    await route.abort('blockedbyclient');
  });

  await page.goto('/chat');
  await page.getByRole('button', { name: '导出测试报告' }).click();
  await expect(page.getByRole('heading', { name: '市场调研报告' })).toBeVisible();

  const exportButton = page.getByRole('button', { name: '导出', exact: true });
  await expect(exportButton).toBeVisible();
  await exportButton.click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /PDF/ }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const file = await readFile(await download.path());
  expect(file.subarray(0, 4).toString()).toBe('%PDF');
  expect(file.length).toBeGreaterThan(10_000);

  await expect(page.getByRole('menu', { name: '导出格式' })).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await exportButton.click();
  const menu = page.getByRole('menu', { name: '导出格式' });
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(seenApis.has(`GET /agent/conversations/${conversationId}/forks`)).toBe(true);
  expect(unexpectedApis, 'Every API used by the PDF browser fixture must be explicit').toEqual([]);
});
