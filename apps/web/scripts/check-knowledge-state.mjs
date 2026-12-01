import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function compile(relativePath) {
  return ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
}

function loadApiExt(request, fetchImpl = async () => assert.fail('unexpected upload')) {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/api-ext.ts'), {
    module,
    exports: module.exports,
    fetch: fetchImpl,
    require: (name) => {
      assert.equal(name, './api');
      return { request };
    },
  });
  return module.exports;
}

test('PDF ingestion uploads an asset, confirms it, then exposes only its trusted URL', async () => {
  const sequence = [];
  const calls = [];
  let cancelledBodies = 0;
  const signal = new AbortController().signal;
  const { ingestionApi } = loadApiExt(
    async (path, init = {}) => {
      sequence.push(`request:${path}`);
      calls.push({ path, init });
      if (path === '/assets/upload-url') {
        return {
          assetId: 'asset-a',
          uploadUrl: 'https://storage.example/upload-a',
          publicUrl: 'https://cdn.example/pending-a.pdf',
          headers: { 'x-upload-token': 'opaque' },
        };
      }
      if (path === '/assets/confirm') {
        return { id: 'asset-a', cdnUrl: 'https://cdn.example/confirmed-a.pdf', sizeBytes: 1024, mimeType: 'application/pdf' };
      }
      assert.fail(`unexpected request: ${path}`);
    },
    async (url, init) => {
      sequence.push(`upload:${url}`);
      calls.push({ path: url, init });
      return { ok: true, status: 200, body: { cancel: async () => { cancelledBodies += 1; } } };
    },
  );
  const file = { name: 'guide.pdf', type: 'application/pdf', size: 1024 };

  const result = await ingestionApi.uploadPdfAsset(file, signal);

  assert.deepEqual(sequence, [
    'request:/assets/upload-url',
    'upload:https://storage.example/upload-a',
    'request:/assets/confirm',
  ]);
  assert.equal(result.assetId, 'asset-a');
  assert.equal(result.assetUrl, 'https://cdn.example/confirmed-a.pdf');
  assert.equal(calls[0].init.signal, signal);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    filename: 'guide.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1024,
  });
  assert.equal(calls[1].init.method, 'PUT');
  assert.equal(calls[1].init.headers['Content-Type'], 'application/pdf');
  assert.equal(calls[1].init.headers['x-upload-token'], 'opaque');
  assert.equal(calls[1].init.body, file);
  assert.equal(calls[1].init.signal, signal);
  assert.equal(calls[2].init.signal, signal);
  assert.deepEqual(JSON.parse(calls[2].init.body), { assetId: 'asset-a' });
  assert.equal(cancelledBodies, 1);
});

test('PDF ingestion rejects unsupported or oversized files before creating an asset', async () => {
  let requests = 0;
  let uploads = 0;
  const { ingestionApi, MAX_INGESTION_PDF_BYTES } = loadApiExt(
    async () => { requests += 1; },
    async () => { uploads += 1; },
  );

  await assert.rejects(
    ingestionApi.uploadPdfAsset({ name: 'notes.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 1024 }),
    /请选择 PDF 文件/,
  );
  await assert.rejects(
    ingestionApi.uploadPdfAsset({ name: 'large.pdf', type: 'application/pdf', size: MAX_INGESTION_PDF_BYTES + 1 }),
    /25 MiB/,
  );
  assert.equal(requests, 0);
  assert.equal(uploads, 0);
});

test('failed PDF storage upload closes its response and never confirms the asset', async () => {
  const requestPaths = [];
  let cancelledBodies = 0;
  const { ingestionApi } = loadApiExt(
    async (path) => {
      requestPaths.push(path);
      return { assetId: 'asset-a', uploadUrl: 'https://storage.example/upload-a', publicUrl: 'https://cdn.example/a.pdf', headers: {} };
    },
    async () => ({ ok: false, status: 503, body: { cancel: async () => { cancelledBodies += 1; } } }),
  );

  await assert.rejects(
    ingestionApi.uploadPdfAsset({ name: 'guide.pdf', type: 'application/pdf', size: 1024 }),
    /PDF 上传失败 \(HTTP 503\)/,
  );
  assert.deepEqual(requestPaths, ['/assets/upload-url']);
  assert.equal(cancelledBodies, 1);
});

test('knowledge RAG and ingestion wrappers forward cancellation signals', async () => {
  const calls = [];
  const { ingestionApi, ragApi } = loadApiExt(async (path, init = {}) => {
    calls.push({ path, init });
    return [];
  });
  const signal = new AbortController().signal;

  await ingestionApi.listJobs(20, signal);
  await ingestionApi.ingestUrl('https://example.com', undefined, [], signal);
  await ingestionApi.ingestPdf('https://cdn.example/confirmed.pdf', undefined, [], signal);
  await ragApi.listDocs(signal);
  await ragApi.retrieve('shipping policy', undefined, signal);
  await ragApi.ingestText('Policy', 'Long policy text', [], signal);

  assert.equal(calls.length, 6);
  for (const call of calls) assert.equal(call.init.signal, signal, call.path);
});

test('knowledge page uses guarded reads, recursive polling and a synchronous submit lock', () => {
  const source = readFileSync(new URL('../app/(app)/knowledge/page.tsx', import.meta.url), 'utf8');

  assert.equal(source.includes('setInterval('), false);
  assert.equal(source.includes('createPollLoop(loadJobs, 3_000)'), true);
  assert.equal(source.includes('submitLock.current'), true);
  assert.equal(source.includes('const deleteLock = useRef(false)'), true);
  assert.equal(source.indexOf('deleteLock.current = true;') < source.indexOf('await confirmDialog'), true);
  assert.equal(source.includes('deleteLock.current = false;'), true);
  assert.equal(source.includes('ingestionApi.uploadPdfAsset(pdfFile!'), true);
  assert.equal(source.includes('PDF presigned URL'), false);
  assert.equal(source.includes('扫描件和图片型 PDF 暂不支持 OCR'), true);
  assert.equal(source.includes('j.errorMessage'), true);
  assert.equal(source.includes('LoadError'), true);
  assert.equal(source.includes('createLatestRequestGuard'), true);
  assert.equal(source.includes('searchRequests.current.cancel()'), true);
});
