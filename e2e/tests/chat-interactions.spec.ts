import { expect, test, type Page } from '@playwright/test';

type MockOptions = { holdStream?: boolean; longHistory?: boolean };
type StreamState = { requests: Array<{ text?: string; conversationId?: string }>; cancels: number };

const USER_A = { tenantId: 'chat-tenant', userId: 'chat-user-a' };
const USER_B = { tenantId: 'chat-tenant', userId: 'chat-user-b' };

function unsignedToken(identity: typeof USER_A): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ tenant_id: identity.tenantId, sub: identity.userId })}.`;
}

function conversationMessages(label: string, long = false) {
  if (!long) return [
    { id: `${label}-user`, role: 'user', content: { text: `${label} 历史消息` } },
    { id: `${label}-assistant`, role: 'assistant', content: { text: `${label} 历史答复` }, model: 'mock' },
  ];
  return Array.from({ length: 36 }, (_, index) => ({
    id: `${label}-${index}`,
    role: index % 2 ? 'assistant' : 'user',
    content: { text: `${label} 第 ${index + 1} 条历史消息。${'用于验证滚动位置的内容。'.repeat(8)}` },
    model: 'mock',
  }));
}

async function mockChat(page: Page, options: MockOptions = {}) {
  const token = unsignedToken(USER_A);
  const conversations = [
    { id: 'conversation-a', title: '会话 A', lastMessageAt: '2026-11-12T08:00:00.000Z', pinned: false },
    { id: 'conversation-b', title: '会话 B', lastMessageAt: '2026-11-12T07:00:00.000Z', pinned: false },
  ];
  const unexpected: string[] = [];

  await page.addInitScript(({ accessToken, holdStream }) => {
    if (!localStorage.getItem('neptune.access_token')) localStorage.setItem('neptune.access_token', accessToken);
    const nativeFetch = window.fetch.bind(window);
    const fixture: StreamState = { requests: [], cancels: 0 };
    (window as any).__chatStreamFixture = fixture;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      const url = new URL(rawUrl, window.location.href);
      if (url.pathname !== '/api/v1/agent/converse') return nativeFetch(input, init);

      const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string; conversationId?: string };
      fixture.requests.push(body);
      const encoder = new TextEncoder();
      const conversationId = body.conversationId ?? 'generated-conversation';
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data:${JSON.stringify({ type: 'conversation', conversationId })}\n\n`));
          controller.enqueue(encoder.encode(`data:${JSON.stringify({ type: 'text_delta', delta: '模拟回复片段' })}\n\n`));
          if (!holdStream) {
            controller.enqueue(encoder.encode('data:{"type":"done"}\n\n'));
            controller.close();
          }
        },
        cancel() { fixture.cancels += 1; },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    };
  }, { accessToken: token, holdStream: options.holdStream ?? false });

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const method = request.method();
    const fixtures: Record<string, unknown> = {
      '/auth/me': { userId: USER_A.userId, tenantId: USER_A.tenantId, email: 'chat@example.test', isAdmin: false },
      '/billing/balance': { credits: 5000 },
      '/branding/public': { isDefault: true },
      '/branding/mine': { isDefault: true },
      '/notifications/unread-count': { count: 0 },
      '/model-gateway/connections': [],
      '/mcp-client/servers': [],
      '/information/digest': { items: [], sourceCount: 0, failedSources: 0 },
      '/memory/consolidate/should-suggest': { shouldSuggest: false },
      '/agent/conversations': conversations,
      '/agent/capabilities': {
        profiles: [{
          id: 'general', name: '通用 Agent', description: '通用任务处理', icon: 'bot',
          modelRequirements: { toolCalling: false, vision: false }, toolNames: [],
          supportsExternalTools: false, maxSteps: 8, availableToolNames: [], source: 'builtin',
          license: 'internal', readiness: 'ready', missingDependencies: [],
        }],
        skills: [], tools: [],
      },
    };
    if (method === 'GET' && Object.hasOwn(fixtures, path)) return route.fulfill({ json: fixtures[path] });
    if (method === 'GET' && path === '/notifications/stream') return route.fulfill({ status: 204 });
    if (method === 'POST' && ['/attribution/track', '/flags/evaluate'].includes(path)) return route.fulfill({ json: {} });
    if (method === 'POST' && path === '/assets/upload-direct') {
      return route.fulfill({ json: { assetId: 'asset-draft', publicUrl: '/mock-assets/draft-report.txt', mimeType: 'text/plain' } });
    }

    const messages = path.match(/^\/agent\/conversations\/([^/]+)\/messages$/);
    if (method === 'GET' && messages) {
      const id = decodeURIComponent(messages[1]);
      const label = id === 'conversation-a' ? 'A' : id === 'conversation-b' ? 'B' : '新会话';
      return route.fulfill({ json: conversationMessages(label, options.longHistory && id === 'conversation-a') });
    }
    if (method === 'GET' && /^\/agent\/conversations\/[^/]+\/(forks|approvals)$/.test(path)) {
      return route.fulfill({ json: [] });
    }

    unexpected.push(`${method} ${path}`);
    return route.abort('blockedbyclient');
  });

  return { token, unexpected };
}

async function streamState(page: Page): Promise<StreamState> {
  return page.evaluate(() => ({ ...(window as any).__chatStreamFixture }));
}

async function openConversationDrawer(page: Page) {
  await page.getByRole('button', { name: '会话', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Agent 任务' });
  await expect(drawer).toBeVisible();
  return drawer;
}

test('desktop drafts are isolated by account and conversation across remounts', async ({ page }) => {
  const fixture = await mockChat(page);
  await page.goto('/chat?c=conversation-a');
  const textarea = page.getByLabel('任务描述');
  await expect(page.getByText('A 历史消息', { exact: true })).toBeVisible();
  await textarea.fill('A 的未发送草稿');
  const attachmentButton = page.getByRole('button', { name: '上传附件' });
  await expect(attachmentButton).toBeEnabled();
  const fileChooser = page.waitForEvent('filechooser');
  await attachmentButton.click();
  await (await fileChooser).setFiles({ name: 'draft-report.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture draft') });
  await expect(page.getByText('draft-report.txt', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: /^会话 B/ }).click();
  await expect(page.getByText('B 历史消息', { exact: true })).toBeVisible();
  await expect(textarea).toHaveValue('');
  await textarea.fill('B 的未发送草稿');
  await page.getByRole('button', { name: /^会话 A/ }).click();
  await expect(textarea).toHaveValue('A 的未发送草稿');
  await expect(page.getByText('draft-report.txt', { exact: true })).toBeVisible();
  await page.reload();
  await expect(textarea).toHaveValue('A 的未发送草稿');
  await expect(page.getByText('draft-report.txt', { exact: true })).toBeVisible();

  await page.evaluate((nextToken) => localStorage.setItem('neptune.access_token', nextToken), unsignedToken(USER_B));
  await page.reload();
  await expect(textarea).toHaveValue('');
  await page.evaluate((nextToken) => localStorage.setItem('neptune.access_token', nextToken), fixture.token);
  await page.reload();
  await expect(textarea).toHaveValue('A 的未发送草稿');
  expect(fixture.unexpected).toEqual([]);
});

test('mobile drawer restores drafts, Enter inserts a newline, and Send submits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockChat(page);
  await page.goto('/chat?c=conversation-a');
  const textarea = page.getByLabel('任务描述');
  await expect(page.getByText('A 历史消息', { exact: true })).toBeVisible();
  await textarea.fill('移动端 A 草稿');

  let drawer = await openConversationDrawer(page);
  await drawer.getByRole('button', { name: /^会话 B/ }).click();
  await expect(page.getByText('B 历史消息', { exact: true })).toBeVisible();
  await textarea.fill('移动端 B 草稿');
  await textarea.press('Enter');
  await expect(textarea).toHaveValue('移动端 B 草稿\n');
  expect((await streamState(page)).requests).toHaveLength(0);
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(async () => (await streamState(page)).requests.length).toBe(1);
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();

  drawer = await openConversationDrawer(page);
  await drawer.getByRole('button', { name: /^会话 A/ }).click();
  await expect(textarea).toHaveValue('移动端 A 草稿');
  expect(fixture.unexpected).toEqual([]);
});

test('desktop Enter is IME-safe, streaming keeps the next draft editable, and Stop restores focus', async ({ page }) => {
  const fixture = await mockChat(page, { holdStream: true });
  await page.goto('/chat?c=conversation-a');
  const textarea = page.getByLabel('任务描述');
  await expect(textarea).toBeEditable();
  await textarea.fill('输入法组合中的提示');
  await textarea.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await expect(textarea).toHaveValue('输入法组合中的提示');
  expect((await streamState(page)).requests).toHaveLength(0);

  await textarea.press('Enter');
  await expect.poll(async () => (await streamState(page)).requests.length).toBe(1);
  await expect(page.getByText('执行中', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible();
  await textarea.fill('下一条仍未发送的草稿');
  await expect(textarea).toBeEditable();
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveValue('下一条仍未发送的草稿');
  await expect.poll(async () => (await streamState(page)).cancels).toBeGreaterThanOrEqual(1);
  await page.reload();
  await expect(textarea).toHaveValue('下一条仍未发送的草稿');
  expect(fixture.unexpected).toEqual([]);
});

test('scrolling away opts out of follow mode until the latest control is used', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await mockChat(page, { longHistory: true });
  await page.goto('/chat?c=conversation-a');
  await expect(page.getByText('A 第 36 条历史消息。', { exact: false })).toBeVisible();
  const scroller = page.locator('div[aria-busy].overflow-y-auto');
  await expect(scroller).toHaveCount(1);
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(96);
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  const latest = page.getByRole('button', { name: '跳到最新消息' });
  await expect(latest).toContainText('回到最新');
  await latest.click();
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2);
  await expect(latest).toBeHidden();
  expect(fixture.unexpected).toEqual([]);
});

test('mobile busy-switch confirmation stays above the drawer and only confirmation stops the run', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await mockChat(page, { holdStream: true });
  await page.goto('/chat?c=conversation-a');
  const textarea = page.getByLabel('任务描述');
  await expect(page.getByText('A 历史消息', { exact: true })).toBeVisible();
  await expect(textarea).toBeEditable();
  await textarea.fill('保持执行直到用户确认');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible();

  let drawer = await openConversationDrawer(page);
  await drawer.getByRole('button', { name: /^会话 B/ }).click();
  let confirmation = page.getByRole('alertdialog', { name: '停止当前执行并切换会话？' });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(drawer).toBeVisible();
  expect((await streamState(page)).cancels).toBe(0);

  await drawer.getByRole('button', { name: /^会话 B/ }).click();
  confirmation = page.getByRole('alertdialog', { name: '停止当前执行并切换会话？' });
  await confirmation.getByRole('button', { name: '停止并切换', exact: true }).click();
  await expect(page.getByText('B 历史消息', { exact: true })).toBeVisible();
  await expect(drawer).toBeHidden();
  await expect(confirmation).toBeHidden();
  await expect.poll(async () => (await streamState(page)).cancels).toBeGreaterThanOrEqual(1);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
  expect(fixture.unexpected).toEqual([]);
});
