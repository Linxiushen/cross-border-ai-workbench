import { expect, test, type Page } from '@playwright/test';

const taskId = 'canvas-task';
const key = 'neptune.studio.dag.v1:test-tenant:test-user:task:canvas-task';
const url = '/studio/native?taskId=canvas-task';
const date = '2026-11-01T00:00:00Z';
const document = { format: 'neptune-studio-dag', schemaVersion: 1, name: '已审核的商品图', updatedAt: date, nodes: [
  { id: 'hero', featureCode: 'v11_text_to_image', label: '商品主图', position: { x: 8, y: 15 }, prompt: '展示商品正面', count: 1 },
], edges: [] };
const artifact = { id: 'a1', artifactKey: 'canvas-key', taskId, title: document.name, kind: 'canvas', version: 1, createdAt: date, content: document };
const checkpoint = { taskId, artifactId: artifact.id, expectedVersion: 5 };

async function fixture(page: Page, draft?: object) {
  const state = { available: false, writes: [] as string[], missingAsset: false };
  await page.addInitScript(({ key, draft }) => {
    localStorage.setItem('neptune.access_token', `e30.${btoa(JSON.stringify({ tenant_id: 'test-tenant', sub: 'test-user' }))}.fixture`);
    if (draft && !sessionStorage.getItem('seeded-canvas')) {
      localStorage.setItem(key, JSON.stringify(draft));
      sessionStorage.setItem('seeded-canvas', '1');
    }
  }, { key, draft });
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    if (path === '/auth/me') return route.fulfill({ json: { tenantId: 'test-tenant', userId: 'test-user', email: 'ui@example.test' } });
    if (path === '/image/provider') return route.fulfill({ json: { provider: 'mock', demo: true, configured: true, features: [] } });
    if (path === '/notifications/stream') return route.fulfill({ status: 204 });
    if (path === '/assets/unavailable') return route.fulfill({ status: 404, json: { detail: '素材已移除' } });
    if (path === '/workstation/tasks/' + taskId && route.request().method() === 'GET') {
      if (!state.available) return route.fulfill({ status: 503, json: { detail: '暂时离线' } });
      return route.fulfill({ json: { id: taskId, title: '商品主图', project: { name: '选品', sourceAssetIds: state.missingAsset ? ['unavailable'] : [] }, status: 'ready', version: 5, artifacts: [artifact] } });
    }
    if (path.startsWith('/workstation/') || path === '/image/jobs') {
      state.writes.push(path);
      return route.abort();
    }
    return route.fulfill({ json: { isDefault: true, credits: 0, count: 0 } });
  });
  return state;
}

const saved = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), key);

test('a failed first read cannot create an empty draft; retry restores the cloud graph even with a missing asset', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(url);
  await expect(page.getByRole('button', { name: '重新加载任务画布' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveCount(0);
  expect(await saved(page)).toBeNull();
  state.available = true;
  state.missingAsset = true;
  let release!: () => void;
  const slowAsset = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/v1/assets/unavailable', async (route) => {
    await slowAsset;
    await route.fulfill({ status: 404, json: { detail: '素材已移除' } });
  });
  try {
    await page.getByRole('button', { name: '重新加载任务画布' }).click();
    await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue(document.name);
  } finally {
    release();
  }
  await expect(page.getByText('1 项项目素材暂时无法读取，可继续编辑画布。')).toBeVisible();
  await expect.poll(() => saved(page)).toMatchObject({ name: document.name, cloudCheckpoint: checkpoint, nodes: [{ id: 'hero' }] });
  expect(state.writes).toEqual([]);
});

test('edits made with an unavailable task retain their original cloud version after refresh', async ({ page }) => {
  const state = await fixture(page, { ...document, cloudCheckpoint: checkpoint });
  await page.goto(url);
  const name = page.getByRole('textbox', { name: '工程名称' });
  await name.fill('本机编辑的标题');
  await expect.poll(() => saved(page)).toMatchObject({ name: '本机编辑的标题', cloudCheckpoint: checkpoint });
  state.available = true;
  await page.reload();
  await expect(name).toHaveValue('本机编辑的标题');
  await expect(page.getByRole('button', { name: '保存到交付任务' })).toBeEnabled();
  expect(state.writes).toEqual([]);
});

test('an older draft without a verified version still requires a conflict decision on the second visit', async ({ page }) => {
  const state = await fixture(page, { ...document, name: '之前保存的标题' });
  state.available = true;
  await page.goto(url);
  const saveCloud = page.getByRole('button', { name: '保存到交付任务' });
  await expect(saveCloud).toBeDisabled();
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible();
  expect((await saved(page)).cloudCheckpoint).toBeUndefined();
  await page.reload();
  await expect(page.getByRole('textbox', { name: '工程名称' })).toHaveValue('之前保存的标题');
  await expect(saveCloud).toBeDisabled();
  await expect(page.getByRole('button', { name: '另存新画布' })).toBeVisible();
  expect(state.writes).toEqual([]);
});

test('the node and pipeline controls cannot submit overlapping generation jobs', async ({ page }) => {
  await fixture(page);
  let submissions = 0;
  let done = false;
  await page.route('**/api/v1/image/jobs', (route) => {
    submissions++;
    return route.fulfill({ json: { jobId: 'fixture-job', status: 'queued' } });
  });
  await page.route('**/api/v1/image/jobs/fixture-job', (route) =>
    route.fulfill({ json: { status: done ? 'done' : 'running', outputs: [] } }));
  await page.goto('/studio/native?feature=v11_text_to_image');
  const nodeRun = page.locator('.react-flow__node').getByRole('button', { name: /运行|生成/ }).last();
  const pipeline = page.getByRole('button', { name: '运行 Pipeline', exact: true });
  await nodeRun.click();
  await expect(pipeline).toBeDisabled();
  await expect.poll(() => submissions).toBe(1);
  done = true;
  await expect(pipeline).toBeEnabled();
  done = false;
  await pipeline.click();
  await expect(nodeRun).toBeDisabled();
  await expect.poll(() => submissions).toBe(2);
  done = true;
  await expect(nodeRun).toBeEnabled();
});
