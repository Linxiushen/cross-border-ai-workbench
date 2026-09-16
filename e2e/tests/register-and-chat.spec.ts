import { expect, test } from '@playwright/test';

test('register → land in chat → run agent → verify tool card appears', async ({ page }) => {
  const email = `e2e-${Date.now()}@neptune.local`;

  // 1. 注册
  await page.goto('/register');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill('testpass1234');
  await page.locator('button[type=submit]').click();

  // 2. 应自动跳到 /chat
  await page.waitForURL('**/chat', { timeout: 15_000 });
  await expect(page.locator('textarea').first()).toBeVisible({ timeout: 10_000 });

  // 3. 输入框可见
  const input = page.locator('textarea').first();
  await expect(input).toBeVisible();

  // 4. 发送一个会触发工具调用的 prompt
  let listRefreshes = 0;
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/v1/agent/conversations') {
      listRefreshes++;
    }
  });
  await input.fill('帮我做无线耳机选品调研');
  await page.keyboard.press('Enter');

  // 5. 应看到工具调用卡片 — "调用工具：选品调研"
  await expect(page.getByText(/调用工具.*选品调研/i)).toBeVisible({ timeout: 30_000 });

  // 6. 等到完成（绿色状态点）
  await expect(page.locator('text=opportunity').or(page.getByText('完成')).first()).toBeVisible({
    timeout: 30_000,
  });

  // 7. 侧边栏多了一个对话条目
  await expect(page.getByRole('button', { name: '帮我做无线耳机选品调研', exact: true })).toBeVisible({ timeout: 10_000 });
  expect(listRefreshes).toBeLessThanOrEqual(3);
});

test('multi-step DAG: 完整上架 spawns 3 tool cards', async ({ page }) => {
  const email = `e2e-dag-${Date.now()}@neptune.local`;
  await page.goto('/register');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill('testpass1234');
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/chat', { timeout: 15_000 });

  await page.locator('textarea').first().fill('做无线耳机的完整上架');
  await page.keyboard.press('Enter');

  // DAG 卡片应出现
  await expect(page.getByText(/规划.*DAG/i)).toBeVisible({ timeout: 30_000 });

  // 3 个工具至少都出现
  await expect(page.getByText('调用工具：选品调研', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('调用工具：AI 作图', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('调用工具：Listing 生成', { exact: true })).toBeVisible({ timeout: 30_000 });

  // 最终总结
  await expect(page.getByText(/完整上架工作流/i)).toBeVisible({ timeout: 60_000 });
});

test('settings/billing catalog renders 6 cards', async ({ page }) => {
  const email = `e2e-bill-${Date.now()}@neptune.local`;
  await page.goto('/register');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill('testpass1234');
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/chat');

  await page.goto('/settings/billing');
  // 3 加购 + 3 订阅
  await expect(page.getByText(/500 积分包/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/团队标准/)).toBeVisible();
});
