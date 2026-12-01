import { expect, test } from './_fixtures';
import { ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON, loginFreshUser, uniqueEmail } from './_helpers';

test('register → land in chat → run agent → verify tool card appears', async ({ page }) => {
  test.skip(!ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON);
  const email = uniqueEmail('register-chat');

  // 1. 注册
  await page.goto('/register');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill('testpass1234');
  await page.locator('button[type=submit]').click();

  // 2. 注册后进入工作站，再打开聊天工作流。
  await page.waitForURL('**/workstation', { timeout: 15_000 });
  await page.goto('/chat');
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

  // 5. 工具卡片包含用户名称和稳定的工具标识。
  await expect(page.getByText('product_research', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('选品调研', { exact: true }).first()).toBeVisible();

  // 6. 等到最终调研总结。
  await expect(page.getByText(/调研完成/)).toBeVisible({
    timeout: 30_000,
  });

  // 7. 侧边栏多了一个对话条目
  await expect(page.getByRole('button', { name: /^帮我做无线耳机选品调研(?:\s|$)/ })).toBeVisible({ timeout: 10_000 });
  expect(listRefreshes).toBeLessThanOrEqual(3);
});

test('multi-step DAG: missing listing model reports partial failure across 3 tools', async ({ page }) => {
  test.skip(!ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON);
  const email = uniqueEmail('dag');
  await page.goto('/register');
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill('testpass1234');
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/workstation', { timeout: 15_000 });
  await page.goto('/chat');

  await page.locator('textarea').first().fill('做无线耳机的完整上架');
  await page.keyboard.press('Enter');

  // DAG 卡片应出现
  await expect(page.getByText(/任务规划 · 3 步/)).toBeVisible({ timeout: 30_000 });

  // 3 个工具至少都出现
  await expect(page.getByText('product_research', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('image_generate', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('listing_generate', { exact: true })).toBeVisible({ timeout: 30_000 });

  // Isolated API deliberately has no real listing model. Two simulated steps
  // succeed; the missing provider must be shown as a failure, never a success.
  await expect(page.getByText(/本次工作流未全部完成/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('2/3 完成', { exact: true })).toBeVisible();
  await expect(page.getByText(/文案模型未配置/).first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText('完整上架工作流执行完毕');
  await expect(page.locator('main')).not.toContainText(/\bundefined\b/);
});

test('settings/billing catalog renders 6 cards', async ({ page, request }) => {
  await loginFreshUser(page, request, 'billing');

  await page.goto('/settings/billing');
  // 3 加购 + 3 订阅
  await expect(page.getByText(/500 积分包/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/团队标准/)).toBeVisible();
  await expect(page.getByRole('button', { name: '立即购买', exact: true })).toHaveCount(3);
  await expect(page.getByRole('button', { name: '立即订阅', exact: true })).toHaveCount(3);
});
