import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function loadModule(path, extras = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, ...extras });
  return module.exports;
}
const delivery = loadModule('../lib/workstation-delivery.ts');
const { createDeliveryRefresh } = loadModule('../components/workstation/delivery-refresh.ts', { AbortController, setTimeout, clearTimeout });
const artifact = (id, key, version, reviewStatus = 'pending') => ({ id, artifactKey: key, version, reviewStatus });

test('only the newest revision per deliverable is selected, independent of array order', () => {
  const approvedOld = artifact('old', 'listing', 1, 'approved');
  const current = artifact('new', 'listing', 3);
  const middle = artifact('middle', 'listing', 2, 'changes_requested');
  const image = artifact('image', 'suite', 1, 'approved');
  const rows = [approvedOld, image, current, middle];
  assert.deepEqual(Array.from(delivery.latestArtifacts(rows), (item) => item.id), ['new', 'image']);
  assert.equal(rows[0], approvedOld, 'does not reorder the source history');
});

test('historic versions and non-review task states cannot be approved', () => {
  const current = artifact('current', 'listing', 2);
  const old = artifact('old', 'listing', 1, 'approved');
  assert.equal(delivery.canReviewArtifact('review', current, current), true);
  assert.equal(delivery.canReviewArtifact('review', old, current), false);
  for (const status of ['draft', 'ready', 'running', 'completed', 'failed', 'canceled']) {
    assert.equal(delivery.canReviewArtifact(status, current, current), false, status);
  }
});

test('model execution and external app submission require a confirmed reusable task', () => {
  assert.equal(delivery.canRunTask('ready'), true);
  assert.equal(delivery.canRunTask('review'), true);
  for (const status of ['draft', 'running', 'completed', 'failed', 'canceled']) assert.equal(delivery.canRunTask(status), false, status);
});

test('activity polls only running work, including active images outside the truncated list', () => {
  assert.equal(delivery.shouldPollTaskActivity({ status: 'review', hasActiveImages: true, imageJobs: [] }), true);
  assert.equal(delivery.shouldPollTaskActivity({ status: 'running', hasActiveImages: false }), true);
  for (const status of ['draft', 'ready', 'review', 'completed', 'failed', 'canceled']) assert.equal(delivery.shouldPollTaskActivity({ status, hasActiveImages: false }), false, status);
  const task = { id: 'task', version: 8, project: { version: 3 } };
  assert.equal(delivery.taskActivityNeedsDetail({ taskId: 'task', taskVersion: 8, projectVersion: 3 }, task), false);
  assert.equal(delivery.taskActivityNeedsDetail({ taskId: 'task', taskVersion: 9, projectVersion: 3 }, task), true);
  assert.equal(delivery.taskActivityNeedsDetail({ taskId: 'task', taskVersion: 8, projectVersion: 4 }, task), true);
  assert.equal(delivery.taskActivityNeedsDetail({ taskId: 'task', taskVersion: 7, projectVersion: 2 }, task), false);
  assert.equal(delivery.taskActivityNeedsDetail({ taskId: 'other', taskVersion: 99, projectVersion: 99 }, task), false);
});

test('background plan changes retain dirty local drafts and expose a conflict instead of replacing input', () => {
  const base = { plan: 'original plan', goal: 'original goal' };
  const local = { plan: 'unsaved local plan', goal: base.goal };
  const incoming = { plan: 'remote revision', goal: 'remote goal' };
  const merged = delivery.mergeTaskEditor(base, local, incoming);
  assert.equal(merged.plan, local.plan);
  assert.equal(merged.goal, local.goal);
  assert.equal(merged.conflict, true);
  assert.equal(delivery.mergeTaskEditor(base, base, incoming).plan, incoming.plan);
  assert.equal(delivery.mergeTaskEditor(base, local, local).conflict, false, 'own successful save is not a conflict');
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let turn = 0; turn < 15; turn++) await Promise.resolve(); };
function refreshHarness(overrides = {}) {
  let timerId = 0;
  const timers = new Map();
  const calls = [];
  const patches = [];
  const queue = createDeliveryRefresh({
    load: (signal) => { const response = deferred(); calls.push({ signal, ...response }); return response.promise; },
    publish: (patch) => patches.push(patch), formatError: () => 'temporary failure',
    pollWhen: (data) => data.active,
    schedule: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    unschedule: (id) => timers.delete(id), now: () => 1234, ...overrides,
  });
  return { queue, calls, patches, timers, fire() { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.callback(); return timer.delay; } };
}

test('automatic reads coalesce and concurrent write completions request at most one trailing fresh read', async () => {
  const h = refreshHarness();
  const initial = h.queue.refresh(false); await flush();
  const firstWrite = h.queue.refresh(true);
  const secondWrite = h.queue.refresh(true);
  assert.equal(firstWrite, secondWrite);
  assert.equal(h.queue.refresh(false), firstWrite);
  assert.equal(h.calls.length, 1);
  h.calls[0].resolve({ active: true }); await initial; await flush();
  assert.equal(h.calls.length, 2);
  assert.equal(h.timers.size, 0, 'no automatic timer races the pending fresh read');
  h.calls[1].resolve({ active: false }); await firstWrite;
  assert.equal(h.timers.size, 0, 'idle results stop polling');
  h.queue.dispose();
});

test('polling waits for completion, backs off read failures and stops after a terminal result', async () => {
  const h = refreshHarness();
  const initial = h.queue.refresh(false); await flush(); h.calls[0].resolve({ active: true }); await initial;
  assert.equal(h.fire(), 4000); await flush();
  assert.equal(h.timers.size, 0, 'a slow request cannot overlap another poll');
  h.calls[1].reject(new Error('offline')); await flush();
  assert.equal(h.fire(), 8000); await flush(); h.calls[2].reject(new Error('offline')); await flush();
  assert.equal(h.fire(), 16000); await flush(); h.calls[3].reject(new Error('offline')); await flush();
  assert.equal(h.fire(), 30000); await flush(); h.calls[4].resolve({ active: false }); await flush();
  assert.equal(h.timers.size, 0);
  h.queue.dispose();
});

test('hiding cancels the active request and any queued trailing read; showing makes exactly one discovery read', async () => {
  const h = refreshHarness();
  const initial = h.queue.refresh(false); await flush();
  const trailing = h.queue.refresh(true);
  h.queue.setVisible(false);
  assert.equal(h.calls[0].signal.aborted, true);
  h.calls[0].resolve({ active: true }); await initial; await trailing; await flush();
  assert.equal(h.calls.length, 1, 'aborted trailing read must not restart while hidden');
  assert.equal(h.timers.size, 0);
  h.queue.setVisible(true); h.queue.refresh(false); await flush();
  assert.equal(h.calls.length, 2);
  h.calls[1].resolve({ active: false }); await flush();
  assert.equal(h.timers.size, 0);
  h.queue.dispose();
});

test('leaving fences late results and clears every timer', async () => {
  const h = refreshHarness();
  const initial = h.queue.refresh(false); await flush();
  h.queue.dispose(); const count = h.patches.length;
  h.calls[0].resolve({ active: true }); await initial;
  assert.equal(h.patches.length, count);
  assert.equal(h.timers.size, 0);
  await h.queue.refresh(); assert.equal(h.calls.length, 1);
});

test('hiding or leaving before the scheduled loader starts sends no request', async () => {
  for (const action of ['hide', 'dispose']) {
    const h = refreshHarness();
    const initial = h.queue.refresh(false);
    if (action === 'hide') h.queue.setVisible(false);
    else h.queue.dispose();
    await initial;
    assert.equal(h.calls.length, 0, action);
    assert.equal(h.timers.size, 0, action);
  }
});

test('a loaded detail snapshot resumes without another full read; an unseen snapshot still loads', async () => {
  const loaded = refreshHarness({ refreshOnResume: false, pollWhen: undefined });
  const initial = loaded.queue.refresh(false); await flush(); loaded.calls[0].resolve({ active: false }); await initial;
  loaded.queue.setVisible(false); loaded.queue.setVisible(true); await flush();
  assert.equal(loaded.calls.length, 1, 'activity version checks control later detail reads');
  loaded.queue.dispose();
  const unseen = refreshHarness({ visible: false, refreshOnResume: false, pollWhen: undefined });
  unseen.queue.setVisible(true); await flush();
  assert.equal(unseen.calls.length, 1, 'initial hidden visits can still load when shown');
  unseen.calls[0].resolve({ active: false }); await flush(); unseen.queue.dispose();
});

test('initial unknown state retries only when a separate real task snapshot confirms execution', async () => {
  const active = refreshHarness({ retryWhileUnknown: () => true });
  const first = active.queue.refresh(false); await flush(); active.calls[0].reject(new Error('offline')); await first;
  assert.equal(active.timers.size, 1); active.queue.dispose();
  const idle = refreshHarness();
  const second = idle.queue.refresh(false); await flush(); idle.calls[0].reject(new Error('offline')); await second;
  assert.equal(idle.timers.size, 0); idle.queue.dispose();
});

test('a real snapshot arriving after initial activity failure discovers once and then respects backoff', async () => {
  let taskRunning = false;
  const h = refreshHarness({ retryWhileUnknown: () => taskRunning });
  const first = h.queue.refresh(false); await flush(); h.calls[0].reject(new Error('offline')); await first;
  assert.equal(h.timers.size, 0, 'no authoritative running snapshot exists yet');
  taskRunning = true;
  const discovery = h.queue.discoverOnce(); h.queue.discoverOnce(); await flush();
  assert.equal(h.calls.length, 2, 'repeated snapshot effects share one discovery read');
  h.calls[1].reject(new Error('still offline')); await discovery;
  h.queue.discoverOnce(); await flush();
  assert.equal(h.calls.length, 2, 'a discovery failure cannot create a tight effect loop');
  assert.equal(h.fire(), 16000, 'the failed discovery counts toward existing exponential backoff');
  await flush(); h.calls[2].resolve({ active: false }); await flush();
  assert.equal(h.timers.size, 0); h.queue.dispose();
});

test('snapshot discovery coalesces an initial read and can discover active images for an idle task', async () => {
  const inFlight = refreshHarness();
  const initial = inFlight.queue.refresh(false); inFlight.queue.discoverOnce(); await flush();
  assert.equal(inFlight.calls.length, 1);
  inFlight.calls[0].resolve({ active: false }); await initial; await flush();
  assert.equal(inFlight.calls.length, 1, 'no trailing discovery duplicates an in-flight initial read');
  inFlight.queue.dispose();
  const images = refreshHarness();
  const failed = images.queue.refresh(false); await flush(); images.calls[0].reject(new Error('offline')); await failed;
  const discover = images.queue.discoverOnce(); await flush(); images.calls[1].resolve({ active: true }); await discover;
  assert.equal(images.timers.size, 1, 'real active-image status enables polling independently of task status');
  assert.equal(images.fire(), 4000); images.queue.dispose(); await flush();
});

test('document editing preserves literal Markdown and validates structured JSON before submission', () => {
  const markdown = '<script>do not execute</script>\n## 真实资料\n- SKU-001';
  assert.equal(delivery.parseArtifactContent('markdown', markdown), markdown);
  assert.equal(JSON.stringify(delivery.parseArtifactContent('json', '{"sku":"SKU-001","count":0}')), '{"sku":"SKU-001","count":0}');
  assert.throws(() => delivery.parseArtifactContent('json', '{invalid}'), /JSON/);
  assert.throws(() => delivery.parseArtifactContent('markdown', '   '), /内容/);
  assert.equal(delivery.artifactEditorText({ sku: '001' }), '{\n  "sku": "001"\n}');
});

test('export names reject path separators, control characters and trailing Windows dots', () => {
  assert.equal(delivery.deliveryFilename('..\\report/:*?\u0000. ', 'json'), '.._report_____.json');
  assert.equal(delivery.deliveryFilename('   ', 'md'), 'task.md');
  assert.equal(delivery.deliveryFilename('a'.repeat(100), 'md').length, 83);
});

function apiHarness(responses) {
  let token = 'initial-token';
  let refreshes = 0;
  const requests = [];
  const fetches = [];
  class ApiError extends Error { constructor(status) { super(`HTTP ${status}`); this.status = status; } }
  const { projectsApi } = loadModule('../lib/workstation-projects-api.ts', {
    require: () => ({ getToken: () => token, ApiError,
      api: { me: async () => { refreshes++; token = 'refreshed-token'; return {}; } },
      request: async (path, init) => { requests.push({ path, init }); return {}; },
    }),
    fetch: async (url, init) => { fetches.push({ url, init }); const response = responses.shift(); if (!response) throw new Error('Unexpected retry'); return response; },
  });
  return { projectsApi, fetches, requests, get refreshes() { return refreshes; } };
}

test('text exports authenticate with a header and refresh once before retrying a 401', async () => {
  let canceled = false;
  const harness = apiHarness([
    { status: 401, ok: false, body: { cancel: async () => { canceled = true; } } },
    { status: 200, ok: true, text: async () => '# 导出产物' },
  ]);
  assert.equal(await harness.projectsApi.exportTask('task/one', 'markdown'), '# 导出产物');
  assert.equal(harness.refreshes, 1);
  assert.equal(canceled, true);
  assert.equal(harness.fetches[0].url, '/api/v1/workstation/tasks/task%2Fone/export?format=markdown');
  assert.equal(harness.fetches[0].init.headers.Authorization, 'Bearer initial-token');
  assert.equal(harness.fetches[1].init.headers.Authorization, 'Bearer refreshed-token');
  assert.equal(harness.fetches.some((item) => item.url.includes('token')), false);
});

test('forbidden export does not retry, and external app writes are submitted exactly once', async () => {
  const harness = apiHarness([{ status: 403, ok: false, json: async () => ({}) }]);
  await assert.rejects(harness.projectsApi.exportTask('task', 'json'), /403/);
  assert.equal(harness.fetches.length, 1);
  assert.equal(harness.refreshes, 0);
  await harness.projectsApi.runMiaoda('task', 8);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].path, '/workstation-apps/miaoda/run');
  assert.equal(harness.requests[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(harness.requests[0].init.body), { taskId: 'task', expectedVersion: 8 });
});
