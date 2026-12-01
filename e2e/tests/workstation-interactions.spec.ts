import { expect, test, type Page } from '@playwright/test';

// All APIs are intercepted: these interaction tests never write to real accounts
// or submit Agent/model requests. The fixture token has no authority.
async function mockWorkstation(page: Page) {
  const now = '2026-11-12T08:00:00.000Z';
  const project = { id: 'interaction-product', name: '旅行背包 · 美国站', sku: 'QA-001', brand: 'QA', marketplace: 'Amazon US', language: 'English', facts: '材质与尺寸已核对。', sourceAssetIds: [], version: 1, createdAt: now, updatedAt: now };
  let task = { id: 'interaction-task', projectId: project.id, title: '背包 Listing 优化', goal: '核对商品规格并交付英文 Listing。', templateKey: 'listing-optimization', mode: 'plan', status: 'draft', plan: '核对商品事实，然后撰写标题与要点。', planSource: 'template', version: 1, conversationId: null, error: null, createdAt: now, updatedAt: now, project, artifacts: [] };
  const writes: Array<{ path: string; body: any }> = [];
  const unexpected: string[] = [];
  await page.addInitScript(() => localStorage.setItem('neptune.access_token', `e30.${btoa(JSON.stringify({ tenant_id: 'interaction-tenant', sub: 'interaction-user' }))}.unsigned-test-fixture`));
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const method = request.method();
    const fixtures: Record<string, unknown> = {
      '/auth/me': { userId: 'interaction-user', tenantId: 'interaction-tenant', email: 'interaction@example.test', isAdmin: false },
      '/billing/balance': { credits: 5000 },
      '/branding/public': { isDefault: true }, '/branding/mine': { isDefault: true },
      '/notifications/unread-count': { count: 0 }, '/model-gateway/connections': [],
      '/mcp-client/servers': [], '/information/digest': { items: [], sourceCount: 0, failedSources: 0 },
      '/workstation/projects': [project], '/workstation/tasks': [task],
      [`/workstation/projects/${project.id}`]: { ...project, tasks: [] },
      [`/workstation/tasks/${task.id}`]: task,
      [`/workstation/tasks/${task.id}/activity`]: { taskId: task.id, taskVersion: task.version, projectVersion: project.version, status: task.status, hasActiveImages: false, imageJobs: [], hasMoreImageJobs: false, updatedAt: now, error: null },
      '/workstation-apps/miaoda/status': { configured: false, available: false, message: '尚未配置应用接口' },
    };
    if (method === 'GET' && Object.hasOwn(fixtures, path)) return route.fulfill({ json: fixtures[path] });
    if (method === 'GET' && path === '/notifications/stream') return route.fulfill({ status: 204 });
    if (method === 'POST' && ['/attribution/track', '/flags/evaluate'].includes(path)) return route.fulfill({ json: {} });
    if (method === 'PATCH' && path === `/workstation/projects/${project.id}`) {
      const body = request.postDataJSON(); writes.push({ path, body });
      if (body.expectedVersion !== project.version) return route.fulfill({ status: 409, json: { message: '商品资料已更新，请核对最新版本后保存' } });
      Object.assign(project, body, { version: project.version + 1 });
      return route.fulfill({ json: project });
    }
    if (method === 'PATCH' && path === `/workstation/tasks/${task.id}`) {
      const body = request.postDataJSON(); writes.push({ path, body });
      await new Promise((resolve) => setTimeout(resolve, 180));
      task = { ...task, plan: body.plan, goal: body.goal, version: task.version + 1, planSource: 'user' };
      return route.fulfill({ json: task });
    }
    if (method === 'POST' && path === `/workstation/tasks/${task.id}/confirm-plan`) {
      writes.push({ path, body: request.postDataJSON() });
      return route.fulfill({ status: 503, json: { detail: '暂时无法确认方案' } });
    }
    if (method === 'POST' && path === `/workstation/tasks/${task.id}/artifacts`) {
      const body = request.postDataJSON(); writes.push({ path, body });
      if (body.expectedVersion !== task.version) return route.fulfill({ status: 409, json: { detail: '任务已有新版本' } });
      const artifact = { ...body, id: 'interaction-artifact', taskId: task.id, artifactKey: 'new-delivery', version: 1, sourceType: 'manual', sourceMessageId: null, sourceAssetIds: [], reviewStatus: 'pending', reviewNote: null, createdAt: now };
      task = { ...task, version: task.version + 1, status: 'review', artifacts: [artifact] };
      return route.fulfill({ json: artifact });
    }
    unexpected.push(`${method} ${path}`);
    return route.abort('blockedbyclient');
  });
  return { project, writes, unexpected, advanceProject() { project.version += 1; project.facts = '另一窗口保存的商品事实。'; }, advanceTask() { task = { ...task, version: task.version + 1 }; } };
}

async function assertFitsViewport(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const panel = page.getByRole('dialog');
  if (await panel.count()) {
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`workstation interactions ${viewport.width}px`, () => {
    test.use({ viewport });

    test('dirty project dismissal preserves edits, traps confirmation focus and restores trigger', async ({ page }, testInfo) => {
      const fixture = await mockWorkstation(page);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto('/workstation');
      const trigger = page.getByRole('button', { name: '新建商品项目', exact: true });
      await trigger.click();
      const editor = page.getByRole('dialog', { name: '新建商品项目', exact: true });
      await editor.getByLabel('项目名称', { exact: true }).fill('未保存的商品项目');
      await editor.getByLabel('已确认的商品资料', { exact: true }).fill('需要保留的商品事实。');
      await editor.getByRole('button', { name: '关闭', exact: true }).click();
      const confirmation = page.getByRole('alertdialog', { name: '放弃未保存的修改？' });
      await expect(confirmation).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('draft-confirmation.png') });
      await expect(confirmation.getByRole('button', { name: '继续编辑' })).toBeFocused();
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        expect(await confirmation.evaluate((node) => node.contains(document.activeElement))).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(confirmation).toBeHidden();
      await expect(editor).toBeVisible();
      await expect(editor.getByLabel('项目名称', { exact: true })).toHaveValue('未保存的商品项目');
      expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
      await assertFitsViewport(page);
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await confirmation.getByRole('button', { name: '放弃修改', exact: true }).click();
      await expect(editor).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.unexpected).toEqual([]);
      expect(errors).toEqual([]);
    });

    test('switching task templates restores each locally edited brief', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto(`/workstation/projects/${fixture.project.id}`);
      await page.getByRole('button', { name: '新建任务', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '定义交付任务' });
      await editor.getByRole('radio', { name: 'Listing 优化', exact: true }).check();
      await editor.getByLabel('交付目标', { exact: true }).fill('保留我的美国站 Listing 要求。');
      await editor.getByRole('radio', { name: '经营日报', exact: true }).check();
      await editor.getByLabel('交付目标', { exact: true }).fill('只使用今天真实的经营数据。');
      await editor.getByRole('radio', { name: 'Listing 优化', exact: true }).check();
      await expect(editor.getByLabel('交付目标', { exact: true })).toHaveValue('保留我的美国站 Listing 要求。');
      await editor.getByRole('radio', { name: '经营日报', exact: true }).check();
      await expect(editor.getByLabel('交付目标', { exact: true })).toHaveValue('只使用今天真实的经营数据。');
      await assertFitsViewport(page);
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '继续编辑' }).click();
      await expect(editor.getByLabel('交付目标', { exact: true })).toHaveValue('只使用今天真实的经营数据。');
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.unexpected).toEqual([]);
    });

    test('a refreshed project cannot erase or silently overwrite an open editor', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto(`/workstation/projects/${fixture.project.id}`);
      await page.getByRole('button', { name: '编辑资料', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑商品项目' });
      const facts = editor.getByLabel('已确认的商品资料', { exact: true });
      await facts.fill('本机仍未保存的规格核对。');
      fixture.advanceProject();
      // Trigger the existing refresh callback while editing, as a background
      // snapshot update would, without interacting through the modal backdrop.
      const response = page.waitForResponse((r) => r.url().endsWith(`/workstation/projects/${fixture.project.id}`) && r.request().method() === 'GET');
      await page.getByRole('button', { name: '刷新', exact: true }).evaluate((button: HTMLButtonElement) => button.click());
      await response;
      await expect(facts).toHaveValue('本机仍未保存的规格核对。');
      await editor.getByRole('button', { name: '保存项目', exact: true }).click();
      await expect(editor.getByRole('alert')).toBeVisible();
      await expect(facts).toHaveValue('本机仍未保存的规格核对。');
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.writes[0].body.expectedVersion).toBe(1);
      await editor.getByRole('button', { name: '载入最新内容', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '继续编辑' }).click();
      await expect(facts).toHaveValue('本机仍未保存的规格核对。');
      await editor.getByRole('button', { name: '载入最新内容', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
      await expect(facts).toHaveValue('另一窗口保存的商品事实。');
      await facts.fill('核对最新版本后保存的规格。');
      await editor.getByRole('button', { name: '保存项目', exact: true }).click();
      await expect(editor).toBeHidden();
      expect(fixture.writes).toHaveLength(2);
      expect(fixture.writes[1].body.expectedVersion).toBe(2);
      expect(fixture.unexpected).toEqual([]);
    });

    test('leaving an edited task requires a decision and an accepted discard stays discarded', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation/tasks/interaction-task');
      const plan = page.getByLabel('执行方案', { exact: true });
      const original = await plan.inputValue();
      await plan.fill('未保存时切换项目应先确认');
      const back = page.getByRole('link', { name: fixture.project.name, exact: true }).first();
      await back.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '继续编辑' }).click();
      expect(new URL(page.url()).pathname).toBe('/workstation/tasks/interaction-task');
      await expect(plan).toHaveValue('未保存时切换项目应先确认');
      await back.click();
      await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
      await expect(page).toHaveURL(new RegExp(`/workstation/projects/${fixture.project.id}$`));
      await page.goBack();
      await expect(plan).toHaveValue(original);
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.unexpected).toEqual([]);
    });

    test('browser history recovers the scoped plan draft and a successful save clears it', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation');
      await page.locator('a[href="/workstation/tasks/interaction-task"]').click();
      const plan = page.getByLabel('执行方案', { exact: true });
      await plan.fill('浏览器返回后需要恢复的任务方案');
      await page.goBack();
      await expect(page).toHaveURL(/\/workstation$/);
      await page.goForward();
      await expect(plan).toHaveValue('浏览器返回后需要恢复的任务方案');
      await expect(page.getByText(/已恢复此标签页未保存的修改/)).toBeVisible();
      await plan.press('Control+s');
      await expect(page.getByText('方案已同步', { exact: true })).toBeVisible();
      await page.goBack(); await page.goForward();
      await expect(plan).toHaveValue('浏览器返回后需要恢复的任务方案');
      await expect(page.getByText(/已恢复此标签页未保存的修改/)).toHaveCount(0);
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.unexpected).toEqual([]);
    });

    test('save shortcut is single-flight, has feedback and undo never silently loses edits', async ({ page }, testInfo) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation/tasks/interaction-task');
      const plan = page.getByLabel('执行方案', { exact: true });
      await plan.fill('  新方案：先核对证据，再起草英文标题。  ');
      await plan.press('Control+s');
      await page.keyboard.press('Control+s');
      await expect(page.getByText('方案已保存', { exact: true })).toBeVisible();
      await expect(page.getByText('方案已同步', { exact: true })).toBeVisible();
      await expect(plan).toHaveValue('新方案：先核对证据，再起草英文标题。');
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.writes[0].body.expectedVersion).toBe(1);
      await plan.fill('继续编辑但暂不保存');
      await page.getByRole('button', { name: '撤销修改', exact: true }).click();
      const confirmation = page.getByRole('alertdialog');
      await confirmation.getByRole('button', { name: '继续编辑' }).click();
      await expect(plan).toHaveValue('继续编辑但暂不保存');
      await page.getByRole('button', { name: '撤销修改', exact: true }).click();
      await confirmation.getByRole('button', { name: '放弃修改' }).click();
      await expect(plan).toHaveValue('新方案：先核对证据，再起草英文标题。');
      await assertFitsViewport(page);
      await plan.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('task-plan.png') });
      expect(fixture.unexpected).toEqual([]);
    });

    test('invalid artifact JSON stays editable and dismissal can preserve the draft', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation/tasks/interaction-task');
      await page.getByRole('button', { name: '补充产物', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '补充交付产物' });
      await editor.getByRole('radio', { name: 'JSON 数据', exact: true }).check();
      const content = editor.getByLabel('JSON 内容', { exact: true });
      await content.fill('{"draft":');
      await editor.getByRole('button', { name: '保存新版本', exact: true }).click();
      await expect(editor.getByText('JSON 格式有误，请检查后保存', { exact: true })).toBeVisible();
      await expect(content).toHaveValue('{"draft":');
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '继续编辑' }).click();
      await expect(content).toHaveValue('{"draft":');
      await assertFitsViewport(page);
      expect(fixture.writes).toHaveLength(0);
      expect(fixture.unexpected).toEqual([]);
    });

    test('new artifact conflict recovery retains content and retries against the inspected task version', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation/tasks/interaction-task');
      await page.getByRole('button', { name: '补充产物', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '补充交付产物' });
      await editor.getByRole('radio', { name: 'JSON 数据', exact: true }).check();
      const content = editor.getByLabel('JSON 内容', { exact: true });
      await content.fill('{"market":"US","verified":true}');
      fixture.advanceTask();
      await editor.getByRole('button', { name: '保存新版本', exact: true }).click();
      await expect(editor.getByRole('alert')).toBeVisible();
      await editor.getByRole('button', { name: '更新任务版本，保留输入', exact: true }).click();
      await expect(content).toHaveValue('{"market":"US","verified":true}');
      await editor.getByRole('button', { name: '保存新版本', exact: true }).click();
      await expect(editor).toBeHidden();
      expect(fixture.writes.map((write) => write.body.expectedVersion)).toEqual([1, 2]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('a saved plan refreshes its version even when confirmation is unavailable', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation/tasks/interaction-task');
      await page.getByLabel('执行方案', { exact: true }).fill('已保存但尚待确认的方案');
      await page.getByRole('button', { name: '确认方案', exact: true }).click();
      await expect(page.getByText('暂时无法确认方案', { exact: true })).toBeVisible();
      await expect(page.getByText('方案已同步', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '确认方案', exact: true }).click();
      await expect.poll(() => fixture.writes.length).toBe(3);
      expect(fixture.writes.filter((write) => !write.path.endsWith('confirm-plan'))).toHaveLength(1);
      expect(fixture.writes.filter((write) => write.path.endsWith('confirm-plan')).map((write) => write.body.expectedVersion)).toEqual([2, 2]);
      expect(fixture.unexpected).toEqual([]);
    });

    test('command search waits for Chinese composition and keeps keyboard results in view', async ({ page }) => {
      const fixture = await mockWorkstation(page);
      await page.goto('/workstation');
      await expect(page.getByRole('heading', { name: '今天，交付什么？' })).toBeVisible();
      await page.keyboard.press('Control+k');
      const search = page.getByRole('combobox');
      await expect(search).toBeFocused();
      await search.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
      await expect(search).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/workstation');
      for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowDown');
      const selected = await search.getAttribute('aria-activedescendant');
      expect(selected).toBeTruthy();
      await expect.poll(() => page.evaluate((id) => {
        const node = document.getElementById(id!);
        const list = node?.closest('[role="listbox"]');
        if (!node || !list) return false;
        const box = node.getBoundingClientRect(), bounds = list.getBoundingClientRect();
        return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
      }, selected)).toBe(true);
      await page.keyboard.press('Control+k');
      await expect(search).toBeHidden();
      expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
      expect(fixture.unexpected).toEqual([]);
    });
  });
}
