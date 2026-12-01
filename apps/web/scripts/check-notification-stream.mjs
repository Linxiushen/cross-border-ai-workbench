import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const module = { exports: {} };
const source = ts.transpileModule(readFileSync(new URL('../lib/notification-stream.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInNewContext(source, { module, exports: module.exports, TextDecoder, fetch });
const { createNotificationSseParser, consumeNotificationStream } = module.exports;
const eventResponse = (body, options = {}) => new Response(body, {
  ...options, headers: { 'Content-Type': 'text/event-stream', ...options.headers },
});

test('named notification events survive every CRLF split, multiline data and keepalives', () => {
  const source = ': keepalive\r\nevent: ready\r\ndata: {}\r\n\r\nevent: unread-count\r\ndata: {"count":3}\r\n\r\nevent: notification\r\ndata: {"id":"一",\r\ndata: "title":"消息"}\r\n\r\n';
  for (let split = 0; split <= source.length; split++) {
    const events = [];
    const parser = createNotificationSseParser(({ event, data }) => events.push([event, JSON.parse(data)]));
    parser.push(source.slice(0, split));
    parser.push(source.slice(split));
    parser.finish();
    assert.deepEqual(events, [['ready', {}], ['unread-count', { count: 3 }], ['notification', { id: '一', title: '消息' }]]);
  }
});

test('parser bounds both incomplete lines and complete event fields', () => {
  assert.throws(() => createNotificationSseParser(() => {}, 12).push('data: too-long'), /too large/);
  assert.throws(() => createNotificationSseParser(() => {}, 12).push('event: x\ndata: a\n'), /too large/);
});

test('notification transport uses bearer headers and decodes fragmented UTF-8', async () => {
  const bytes = new TextEncoder().encode('event: ready\ndata: {}\n\nevent: notification\ndata: {"title":"你好"}\n\n');
  const events = [];
  let request;
  const response = eventResponse(new ReadableStream({ start(controller) {
    for (let index = 0; index < bytes.length; index++) controller.enqueue(bytes.slice(index, index + 1));
    controller.close();
  } }));
  await consumeNotificationStream('header-only-token', new AbortController().signal, ({ event, data }) => events.push([event, JSON.parse(data)]), async (url, init) => {
    request = { url, init };
    return response;
  });
  assert.equal(request.url, '/api/v1/notifications/stream');
  assert.equal(request.init.headers.Authorization, 'Bearer header-only-token');
  assert.equal(request.init.cache, 'no-store');
  assert.deepEqual(events, [['ready', {}], ['notification', { title: '你好' }]]);
  assert.equal(response.body.locked, false);
});

test('abort stops callbacks in the same network chunk and releases a pending reader', async () => {
  const abort = new AbortController();
  const events = [];
  let cancelled = 0;
  const response = eventResponse(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('event: ready\ndata: {}\n\nevent: notification\ndata: {"id":"late"}\n\n'));
    },
    cancel() { cancelled++; },
  }));
  await consumeNotificationStream('token', abort.signal, ({ event }) => {
    events.push(event);
    abort.abort();
  }, async () => response);
  assert.deepEqual(events, ['ready']);
  assert.equal(cancelled, 1);
  assert.equal(response.body.locked, false);

  const pendingAbort = new AbortController();
  let readStarted;
  const started = new Promise((resolve) => { readStarted = resolve; });
  const pendingResponse = eventResponse(new ReadableStream({ pull() { readStarted(); }, cancel() { cancelled++; } }));
  const consumption = consumeNotificationStream('token', pendingAbort.signal, () => assert.fail('No event expected'), async () => pendingResponse);
  await started;
  pendingAbort.abort();
  await consumption;
  assert.equal(cancelled, 2);
  assert.equal(pendingResponse.body.locked, false);
});

test('HTTP and non-SSE responses close bodies without exposing response text', async () => {
  for (const options of [{ status: 401 }, { headers: { 'Content-Type': 'text/html' } }]) {
    let cancelled = false;
    const response = eventResponse(new ReadableStream({ cancel() { cancelled = true; } }), options);
    await assert.rejects(
      consumeNotificationStream('secret', new AbortController().signal, () => assert.fail('No event expected'), async () => response),
      (error) => /^Notification stream unavailable \(\d+\)$/.test(error.message) && !error.message.includes('secret'),
    );
    assert.equal(cancelled, true);
  }
});

test('already-aborted and late fetch responses do not dispatch or retain a body', async () => {
  const abort = new AbortController();
  abort.abort();
  await consumeNotificationStream('token', abort.signal, () => assert.fail('No event expected'), async () => assert.fail('No request expected'));

  const pendingAbort = new AbortController();
  let resolveFetch;
  let cancelled = false;
  const response = eventResponse(new ReadableStream({ cancel() { cancelled = true; } }));
  const consumption = consumeNotificationStream('token', pendingAbort.signal, () => assert.fail('No event expected'), () => new Promise((resolve) => { resolveFetch = resolve; }));
  pendingAbort.abort();
  resolveFetch(response);
  await consumption;
  assert.equal(cancelled, true);
});
