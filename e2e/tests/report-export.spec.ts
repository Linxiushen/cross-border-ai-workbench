import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { loginFreshUser } from './_helpers';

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

test('completed assistant report exports a nonempty PDF on desktop and fits mobile', async ({ page, request }) => {
  await loginFreshUser(page, request, 'report-export');

  const conversationId = 'e2e-report-fixture';
  await page.route('**/api/v1/agent/conversations', (route) => route.fulfill({
    json: [{ id: conversationId, title: '导出测试报告', lastMessageAt: new Date().toISOString(), pinned: false }],
  }));
  await page.route(`**/api/v1/agent/conversations/${conversationId}/messages`, (route) => route.fulfill({
    json: [{ id: 'e2e-report-message', role: 'assistant', content: { text: report } }],
  }));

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
});
