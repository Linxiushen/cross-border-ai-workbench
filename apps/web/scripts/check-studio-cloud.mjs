import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const cache = new Map();
function loadTs(path) {
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} };
  cache.set(path, module.exports);
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, {
    module, exports: module.exports, URL, TextEncoder, AbortController, setTimeout, clearTimeout,
    require: (name) => {
      if (name === '@linkfox/shared') return loadTs('../../../packages/shared/src/index.ts');
      throw new Error(`Unexpected runtime dependency ${name}`);
    },
  }, { filename: path });
  return module.exports;
}
const cloud = loadTs('../lib/studio/dag-cloud.ts');
const documents = loadTs('../lib/studio/dag-document.ts');
const runtime = loadTs('../lib/studio/dag-runtime.ts');
const normalize = (value) => JSON.parse(JSON.stringify(value));
const assetId = '11111111-1111-4111-8111-111111111111';
const canvas = (id = 'canvas1', version = 1, createdAt = '2026-11-01T00:00:00Z') => ({ id, taskId: 'task1', artifactKey: 'canvas-key', version, title: 'Canvas', kind: 'canvas', content: {}, createdAt });
const task = (overrides = {}) => ({ id: 'task1', version: 7, status: 'ready', artifacts: [], ...overrides });
const provider = { provider: 'linkfox', demo: false, configured: true, features: ['v03_compose_scene'] };
const document = () => documents.parseDagDocument(JSON.stringify({ format: 'neptune-studio-dag', schemaVersion: 1, name: 'Product canvas', updatedAt: '2026-11-01T00:00:00Z', nodes: [{ id: 'n1', featureCode: 'v03_compose_scene', label: 'Scene', position: { x: 0, y: 0 }, prompt: 'Living room', count: 3, ownSource: { assetId, cdnUrl: 'https://cdn.example.com/owned.png', mimeType: 'image/png', name: 'Original' } }], edges: [] }));

test('local drafts are isolated by tenant, user, task and explicitly opened version', () => {
  assert.equal(documents.dagStorageKey('t', 'u'), 'neptune.studio.dag.v1:t:u');
  const keys = [documents.dagStorageKey('t1', 'u1', 'task1'), documents.dagStorageKey('t1', 'u2', 'task1'), documents.dagStorageKey('t2', 'u1', 'task1'), documents.dagStorageKey('t1', 'u1', 'task2'), documents.dagStorageKey('t1', 'u1', 'task1', 'old-version')];
  assert.equal(new Set(keys).size, keys.length);
  assert.throws(() => documents.dagStorageKey('', 'u'), /账户/);
});

test('an explicit old canvas version loads exactly that version, never an unrelated artifact', () => {
  const old = canvas('v1', 1), latest = canvas('v2', 2, '2026-11-02T00:00:00Z');
  const unrelated = { ...canvas('text', 1, '2026-11-03T00:00:00Z'), kind: 'markdown' };
  assert.equal(cloud.selectCanvasArtifact([old, latest, unrelated], 'v1'), old);
  assert.equal(cloud.selectCanvasArtifact([old, latest, unrelated]), latest);
  assert.throws(() => cloud.selectCanvasArtifact([old, unrelated], 'text'), /不存在/);
  assert.throws(() => cloud.selectCanvasArtifact([old], 'foreign-id'), /不存在/);
});

test('a local checkpoint cannot borrow another task or missing artifact baseline', () => {
  const detail = task({ artifacts: [canvas()] });
  const foreignArtifact = task({ artifacts: [{ ...canvas(), taskId: 'another-task' }] });
  assert.equal(cloud.readCanvasCheckpoint({ taskId: 'task1', expectedVersion: 5, artifactId: 'canvas1' }, foreignArtifact), null);
  assert.deepEqual(normalize(cloud.readCanvasCheckpoint({ taskId: 'task1', expectedVersion: 5, artifactId: 'canvas1' }, detail)), { taskId: 'task1', expectedVersion: 5, artifactId: 'canvas1' });
  for (const invalid of [{ taskId: 'other', expectedVersion: 5, artifactId: 'canvas1' }, { taskId: 'task1', expectedVersion: 0, artifactId: null }, { taskId: 'task1', expectedVersion: 5, artifactId: 'missing' }]) assert.equal(cloud.readCanvasCheckpoint(invalid, detail), null);
});

test('cloud revisions carry the original base, task version and deduplicated source IDs', () => {
  const doc = document();
  doc.nodes.push({ ...doc.nodes[0], id: 'n2' });
  const input = cloud.canvasArtifactInput(doc, task({ version: 12 }), canvas('old', 2), 7);
  assert.deepEqual(normalize(input.sourceAssetIds), [assetId]);
  assert.equal(input.expectedVersion, 7); // Do not silently refresh an old local edit to overwrite concurrent changes.
  assert.equal(input.artifactKey, 'canvas-key');
  assert.equal(input.baseVersion, 2);
  assert.equal(input.kind, 'canvas');
  assert.equal(input.content, doc);
});

test('an explicitly new canvas has no revision identity and a running task cannot be saved', () => {
  const input = cloud.canvasArtifactInput(document(), task(), null);
  assert.equal(input.artifactKey, undefined);
  assert.equal(input.baseVersion, undefined);
  assert.throws(() => cloud.canvasArtifactInput(document(), task({ status: 'running' }), null), /执行中/);
  assert.throws(() => cloud.canvasArtifactInput(document(), task(), { ...canvas(), taskId: 'other' }), /不属于/);
});

test('cloud save rejects local source IDs and enforces the smaller server artifact size limit', () => {
  const doc = document();
  doc.nodes[0].ownSource.assetId = 'local_123';
  assert.throws(() => cloud.canvasArtifactInput(doc, task(), null), /上传/);
  const large = document();
  large.nodes = Array.from({ length: 45 }, (_, i) => ({ ...large.nodes[0], id: `n${i}`, prompt: 'a'.repeat(30000) }));
  assert.throws(() => cloud.canvasArtifactInput(large, task(), null), /1 MB/);
});

test('imported cloud documents validate their format and restore without executable runtime state', () => {
  const doc = document();
  const raw = { ...doc, nodes: [{ ...doc.nodes[0], runtime: { status: 'done', outputs: [{ url: 'https://untrusted.example/generated' }] }, onRun: 'malicious' }] };
  const safe = documents.restoreDagDocument(documents.parseDagDocument(JSON.stringify(raw)));
  assert.equal(safe.nodes[0].data.runtime, undefined);
  assert.equal(safe.nodes[0].data.onRun, undefined);
  assert.throws(() => documents.parseDagDocument(JSON.stringify({ ...doc, format: 'other-format' })), /不是 Studio/);
  assert.throws(() => documents.parseDagDocument(JSON.stringify({ ...doc, nodes: [{ ...doc.nodes[0], ownSource: { ...doc.nodes[0].ownSource, cdnUrl: 'data:image/png;base64,xxx' } }] })), /HTTP/);
});

test('image requests include real billing count and optional task linkage at the top level', () => {
  const input = { featureCode: 'v03_compose_scene', count: 4, prompt: 'Product', sourceImageUrls: ['https://cdn.example.com/owned.png'] };
  const request = cloud.canvasImageJobRequest(input, 'task1');
  assert.equal(request.taskId, 'task1');
  assert.equal(request.count, 4);
  assert.equal(request.inputs.count, 4);
  assert.equal(request.inputs.featureCode, undefined);
  assert.equal(cloud.canvasImageJobRequest(input).taskId, undefined);
});

test('task generation blocks inaccessible tasks, unconfirmed plans and demo/unconfigured providers', () => {
  assert.match(cloud.taskGenerationBlocked(null, provider), /无权访问/);
  assert.match(cloud.taskGenerationBlocked(task({ status: 'draft' }), provider), /确认方案/);
  assert.match(cloud.taskGenerationBlocked(task(), { ...provider, provider: 'mock', demo: false }), /演示/);
  assert.match(cloud.taskGenerationBlocked(task(), { ...provider, configured: false }), /尚未配置/);
  assert.match(cloud.taskGenerationBlocked(task(), null), /尚未确认/);
  assert.equal(cloud.taskGenerationBlocked(task(), provider), null);
});

test('leaving a task cancels future node submissions before any provider job is created', async () => {
  const controller = new AbortController();
  controller.abort();
  let creates = 0;
  const api = { createJob: async () => { creates++; return { jobId: 'job' }; }, getJob: async () => ({ status: 'done', outputs: [] }) };
  const node = { id: 'n1', featureCode: 'v03_compose_scene', count: 1, prompt: '', position: { x: 0, y: 0 } };
  const result = await runtime.runNode(node, null, api, { signal: controller.signal });
  assert.equal(result.status, 'failed');
  assert.equal(creates, 0);
  await runtime.runPipeline([node, { ...node, id: 'n2' }], [], api, { signal: controller.signal });
  assert.equal(creates, 0);
});
