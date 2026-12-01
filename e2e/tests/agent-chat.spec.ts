/**
 * agent-chat.spec.ts — /chat → send message → SSE stream event
 *
 * Verifies the core agent loop:
 *   1. Register a fresh user via API (fast, avoids form flake)
 *   2. Prime tokens, navigate to /chat
 *   3. Type into the composer textarea and press Enter
 *   4. Observe at least one SSE event (response body chunk OR tool call card
 *      OR streamed assistant message) within a generous timeout
 *
 * The web app uses fetch-based SSE under the hood via /agent/stream or
 * /chat/stream — we listen on both network response and rendered DOM as
 * complementary signals to keep the test resilient to refactors.
 */

import { expect, test } from './_fixtures';
import { ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON, loginFreshUser } from './_helpers';

test.describe('agent chat', () => {
  test('register → /chat shows composer', async ({ page, request }) => {
    await loginFreshUser(page, request, 'chat-mount');
    await page.goto('/chat');

    const textarea = page.locator('textarea').first();
    await expect(textarea).toBeVisible({ timeout: 15_000 });
    // Composer placeholder is locale-aware — assert on the input role only.
    await expect(textarea).toBeEditable();
  });

  test('send message → SSE stream emits at least one chunk', async ({ page, request }) => {
    test.skip(!ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON);
    await loginFreshUser(page, request, 'chat-sse');
    await page.goto('/chat');

    const textarea = page.locator('textarea').first();
    await expect(textarea).toBeVisible({ timeout: 15_000 });

    await textarea.fill('帮我做无线耳机选品调研');
    const streamResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/v1/agent/converse' &&
      response.request().method() === 'POST',
    );
    await page.keyboard.press('Enter');
    const stream = await streamResponse;
    expect([200, 201]).toContain(stream.status());
    expect(stream.headers()['content-type']).toContain('text/event-stream');
    await expect(page.getByText('product_research', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('选品调研', { exact: true }).first()).toBeVisible();
  });

  test('conversation persists in sidebar after send', async ({ page, request }) => {
    test.skip(!ALLOW_MODEL_GENERATION, MODEL_GENERATION_SKIP_REASON);
    await loginFreshUser(page, request, 'chat-sidebar');
    await page.goto('/chat');

    const textarea = page.locator('textarea').first();
    await expect(textarea).toBeVisible({ timeout: 15_000 });

    // Keep the prompt below the server's 24-character title limit.
    const prompt = `qa-e2e persist ${Date.now().toString().slice(-6)}`;
    await textarea.fill(prompt);
    await page.keyboard.press('Enter');

    // A static sidebar is not evidence that the new conversation persisted.
    const conversationButton = page.getByRole('button', { name: new RegExp(`^${prompt}(?:\\s|$)`) });
    await expect(conversationButton).toBeVisible();
    await page.reload();
    await expect(conversationButton).toBeVisible();
  });

  test('unauthenticated /chat redirects to /login', async ({ page }) => {
    // No tokens primed — guard should bounce us.
    await page.goto('/chat');
    // Allow either a client-side redirect or a server-side 401 → /login.
    await page.waitForURL(/\/login/, { timeout: 10_000 });
    await expect(page.locator('input[type=email]')).toBeVisible();
  });
});
