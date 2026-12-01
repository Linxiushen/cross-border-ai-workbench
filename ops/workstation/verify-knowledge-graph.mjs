// Visual contract check: main-workbench auth/conversation APIs are fixtures;
// Online generation uses real ChatGraph; offline generation uses the production exporter.
// Neither scenario calls a model. Pass --offline-only to omit the external service check.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { chromium } = require('playwright');
require('tsx/cjs');
const { createOutlineProject, exportConversation } = require('./src/modules/workstation-apps/chatgraph.contract.ts');
const base = process.env.WORKSTATION_PREVIEW_URL || 'http://localhost:3000';
const graphBase = process.env.CHATGRAPH_BASE_URL || 'http://127.0.0.1:4317';
const offlineOnly = process.argv.includes('--offline-only');
const conversationId = '1a63362a-615b-41c7-9881-74c6e018ca9e';
const messages = [
  { id: 'source-user-1', role: 'user', content: '比较两款旅行收纳产品，分别记录成本、适用人群与用户证据。' },
  { id: 'source-agent-1', role: 'assistant', content: '建议先整理可核实的用户反馈，再把成本与使用场景关联。当前没有外部证据，结论需要补充真实数据。' },
  { id: 'source-user-2', role: 'user', content: '将尚未验证的结论列为待核查，再决定是否进入设计阶段。' },
];
const offlineGraph = createOutlineProject(exportConversation('旅行收纳产品研究', messages));
const scenarios = [{ id: 'offline', graph: offlineGraph, status: { configured: false, reachable: false, aiConfigured: false, message: '未配置知识服务' }, resultLabel: '工作站原文画布 · 未调用模型' }];
if (!offlineOnly) {
  const response = await fetch(new URL('/api/import', graphBase), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '旅行收纳产品研究', text: JSON.stringify({ messages }), platform: 'Neptune Agent', complete: 'provided', mode: 'outline' }) });
  assert.equal(response.status, 200);
  const graph = await response.json();
  assert.equal(graph.schemaVersion, 2); assert.equal(graph.mode, 'outline'); assert.equal(graph.messages.length, 3);
  scenarios.unshift({ id: 'online', graph, status: { configured: true, reachable: true, aiConfigured: false, message: '知识服务已连接', version: '0.4.2' }, resultLabel: 'ChatGraph 原文整理 · 未调用模型' });
}
const screenshotDir = fileURLToPath(new URL('../../_shots/', import.meta.url));
await mkdir(screenshotDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const errors = [];
try {
  for (const scenario of scenarios) {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    let importCalls = 0; let projectCalls = 0;
    await context.addInitScript(() => localStorage.setItem('neptune.access_token', 'synthetic-visual-fixture'));
    await context.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
      let data = {};
      if (path === '/auth/me') data = { userId: 'visual-user', tenantId: 'visual-tenant', email: 'preview@example.test' };
      else if (path === '/billing/balance') data = { credits: 120 };
      else if (path === '/agent/conversations') data = [{ id: 'decoy-conversation', title: '其他会话', lastMessageAt: '2026-11-03T00:00:00Z' }, { id: conversationId, title: '旅行收纳产品研究', lastMessageAt: '2026-11-03T00:00:00Z' }];
      else if (path === '/workstation-apps/chatgraph/status') data = scenario.status;
      else if (path === '/workstation-apps/chatgraph/import') {
        importCalls++;
        assert.equal(scenario.id, 'online', 'an offline canvas must never call external import');
        assert.equal(route.request().postDataJSON().mode, 'outline');
        data = { graph: scenario.graph, engine: 'chatgraph', persisted: false };
      }
      else if (path === `/workstation-apps/chatgraph/project/${conversationId}`) { projectCalls++; data = offlineGraph; }
      else if (path.startsWith('/notifications')) data = { count: 0, items: [] };
      else if (path.includes('/branding')) data = { appName: 'Neptune' };
      await route.fulfill({ json: data });
    });
    const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${base}/knowledge-graph?c=${conversationId}`, { waitUntil: 'domcontentloaded' });
    await page.getByText(scenario.status.message, { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /旅行收纳产品研究/ }).getAttribute('aria-pressed'), 'true', 'the requested conversation must be selected');
    assert.equal(await page.getByRole('button', { name: 'AI 结构化', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '整理为图谱', exact: true }).click();
    await page.getByText(scenario.resultLabel, { exact: true }).waitFor();
    await page.getByRole('button', { name: /比较两款旅行收纳产品/ }).click();
    assert.equal(await page.locator('aside[aria-label="节点与原文"] article').getByText(messages[0].content, { exact: true }).count(), 1);
    const size = await page.evaluate(() => ({ width: window.innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(size.content <= size.width, `horizontal document overflow at ${viewport.width}: ${size.content}`);
    await page.screenshot({ path: `${screenshotDir}/workstation-knowledge-${scenario.id}-${viewport.width}.png`, fullPage: true });
    await page.getByRole('button', { name: '节点列表', exact: true }).click();
    await page.getByRole('button', { name: /将尚未验证的结论/ }).click();
    await page.locator('aside[aria-label="节点与原文"]').getByText(messages[2].content, { exact: true }).last().waitFor();
    assert.equal(importCalls, scenario.id === 'online' ? 1 : 0);
    assert.equal(projectCalls, scenario.id === 'offline' ? 1 : 0);
    await context.close();
  }
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checked: [...(offlineOnly ? [] : ['real ChatGraph outline schema-v2']), 'production offline project contract', 'no external import in offline mode', 'AI disabled without model', 'requested conversation selection', 'node-to-source mapping', 'desktop and mobile overflow', 'canvas/list selection'], upstreamPaidCalls: 0, workbenchApi: 'visual fixtures', scenarios: scenarios.map((scenario) => scenario.id), screenshots: screenshotDir }, null, 2));
} finally { await browser.close(); }
