import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const compile = (path) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const streamModule = { exports: {} };
vm.runInNewContext(compile('../lib/agent-stream.ts'), {
  module: streamModule, exports: streamModule.exports, setTimeout, clearTimeout,
});
const streamUtils = streamModule.exports;
const interactionModule = { exports: {} };
vm.runInNewContext(compile('../lib/chat-interaction.ts'), {
  module: interactionModule, exports: interactionModule.exports,
});
const chatInteraction = interactionModule.exports;

function memoryDraftStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('chat drafts are isolated by account and conversation and preserve valid uploaded attachments', () => {
  const storage = memoryDraftStorage();
  const userA = { tenantId: 'tenant-1', userId: 'user-a' };
  const userB = { tenantId: 'tenant-1', userId: 'user-b' };
  const first = chatInteraction.chatDraftKey(userA, 'conversation/one');
  const second = chatInteraction.chatDraftKey(userA, 'conversation/two');
  const userANew = chatInteraction.chatDraftKey(userA);
  const userBNew = chatInteraction.chatDraftKey(userB);
  assert.notEqual(first, second);
  assert.notEqual(userANew, userBNew);
  chatInteraction.writeChatDraft(storage, first, {
    text: '  keep my spacing\n',
    attachments: [{ assetId: 'asset-1', cdnUrl: '/asset/1', mimeType: 'image/png', name: 'one.png' }],
  });
  assert.equal(chatInteraction.readChatDraft(storage, first).text, '  keep my spacing\n');
  assert.equal(chatInteraction.readChatDraft(storage, first).attachments[0].assetId, 'asset-1');
  assert.equal(chatInteraction.readChatDraft(storage, second).text, '');

  chatInteraction.writeChatDraft(storage, userANew, { text: 'private to user A', attachments: [] });
  assert.equal(chatInteraction.readChatDraft(storage, userBNew).text, '');

  chatInteraction.writeChatDraft(storage, first, { text: '   ', attachments: [] });
  assert.equal(storage.values.has(first), false);
});

test('chat draft recovery ignores corrupt payloads and unavailable storage', () => {
  const storage = memoryDraftStorage();
  const key = chatInteraction.chatDraftKey({ tenantId: 'tenant-1', userId: 'user-a' }, undefined, 'delivery/task');
  storage.values.set(key, '{broken');
  assert.equal(chatInteraction.readChatDraft(storage, key).text, '');
  assert.doesNotThrow(() => chatInteraction.writeChatDraft({
    getItem: () => null,
    setItem: () => { throw new Error('quota'); },
    removeItem: () => { throw new Error('blocked'); },
  }, key, { text: 'draft', attachments: [] }));
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, 'sessionStorage', { get() { throw new Error('SecurityError'); } });
  assert.equal(chatInteraction.getChatDraftStorage(blockedWindow), null);
  assert.equal(chatInteraction.chatDraftKey(null), null);
  assert.doesNotThrow(() => chatInteraction.writeChatDraft(null, null, { text: 'not persisted', attachments: [] }));
});

test('chat Enter behavior is IME-safe, mobile-safe and keeps a stable near-bottom threshold', () => {
  assert.equal(chatInteraction.shouldSubmitChatKey({ key: 'Enter', shiftKey: false }, true), true);
  assert.equal(chatInteraction.shouldSubmitChatKey({ key: 'Enter', shiftKey: true }, true), false);
  assert.equal(chatInteraction.shouldSubmitChatKey({ key: 'Enter', shiftKey: false, isComposing: true }, true), false);
  assert.equal(chatInteraction.shouldSubmitChatKey({ key: 'Enter', shiftKey: false, keyCode: 229 }, true), false);
  assert.equal(chatInteraction.shouldSubmitChatKey({ key: 'Enter', shiftKey: false }, false), false);
  assert.equal(chatInteraction.isNearChatBottom({ scrollHeight: 1000, scrollTop: 404, clientHeight: 500 }), true);
  assert.equal(chatInteraction.isNearChatBottom({ scrollHeight: 1000, scrollTop: 403, clientHeight: 500 }), false);
});

test('SSE preserves CRLF, multiline data, comments and the final frame at every split', () => {
  const source = ': keepalive\r\nevent: message\r\ndata:{"type":"text_delta",\r\ndata: "delta":"你好"}\r\n\r\ndata: {"type":"done"}';
  for (let split = 0; split <= source.length; split++) {
    const events = [];
    const parser = streamUtils.createSseParser((data) => events.push(JSON.parse(data)));
    parser.push(source.slice(0, split));
    parser.push(source.slice(split));
    parser.finish();
    assert.deepEqual(events, [{ type: 'text_delta', delta: '你好' }, { type: 'done' }]);
  }
});

test('SSE accepts one-character chunks and limits unterminated events', () => {
  const events = [];
  const parser = streamUtils.createSseParser((data) => events.push(data));
  for (const char of 'data: a\r\rdata:b\n\n') parser.push(char);
  parser.finish();
  assert.deepEqual(events, ['a', 'b']);
  assert.throws(() => streamUtils.createSseParser(() => {}, 12).push('data: unterminated'), /事件过大/);
  const bounded = streamUtils.createSseParser(() => {}, 12);
  assert.throws(() => bounded.push('data: a\ndata: b\n'), /事件过大/);
});

function clock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    schedule(fn, delay) { const id = ++nextId; timers.set(id, { at: now + delay, fn }); return id; },
    unschedule(id) { timers.delete(id); },
    advance(to) {
      while (true) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > to) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
      }
      now = to;
    },
    get timers() { return timers.size; },
  };
}

const eventResponse = (body, options = {}) => new Response(body, {
  ...options,
  headers: { 'Content-Type': 'text/event-stream', ...options.headers },
});

async function settlesWithin(promise, message = 'operation did not settle') {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 500); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('1,000 rapid tokens have immediate first feedback and at most 33 text updates', () => {
  const time = clock();
  const events = [];
  const batch = streamUtils.createAgentDeltaBatcher((event) => events.push(event), 32, time.schedule, time.unschedule);
  batch.push({ type: 'text_delta', delta: '0,' });
  assert.equal(events[0].delta, '0,');
  for (let index = 1; index < 1000; index++) {
    time.advance(index);
    batch.push({ type: 'text_delta', delta: `${index},` });
  }
  batch.push({ type: 'done' });
  const updates = events.filter((event) => event.type === 'text_delta');
  assert.equal(updates.map((event) => event.delta).join(''), Array.from({ length: 1000 }, (_, index) => `${index},`).join(''));
  assert.ok(updates.length <= 33, `${updates.length} updates`);
  assert.equal(events.at(-1).type, 'done');
  assert.equal(time.timers, 0);
});

test('revisions, tools, message boundaries and cancellation never reorder or lose accepted deltas', () => {
  const time = clock();
  const events = [];
  const batch = streamUtils.createAgentDeltaBatcher((event) => events.push(event), 32, time.schedule, time.unschedule);
  for (const event of [
    { type: 'thinking_delta', delta: 'plan' },
    { type: 'thinking_delta', delta: 'ning' },
    { type: 'tool_use_start', toolUseId: 'tool' },
    { type: 'text_delta', delta: 'draft' },
    { type: 'text_delta', delta: ' discarded' },
    { type: 'message_revise' },
    { type: 'text_delta', delta: 'final', messageId: 'one' },
    { type: 'text_delta', delta: ' answer', messageId: 'one' },
    { type: 'text_delta', delta: 'next', messageId: 'two' },
  ]) batch.push(event);
  batch.flush();
  batch.cancel();
  batch.push({ type: 'text_delta', delta: 'ignored' });
  time.advance(1000);
  assert.deepEqual(events.map((event) => event.delta ?? event.type), ['plan', 'ning', 'tool_use_start', 'draft', ' discarded', 'message_revise', 'final', ' answer', 'next']);
  assert.equal(time.timers, 0);
});

test('batch cancellation is reentrant for immediate and timer-delivered deltas', () => {
  const immediateTime = clock();
  let immediateBatch;
  immediateBatch = streamUtils.createAgentDeltaBatcher(() => immediateBatch.cancel(), 32, immediateTime.schedule, immediateTime.unschedule);
  immediateBatch.push({ type: 'text_delta', delta: 'first' });
  assert.equal(immediateTime.timers, 0);

  const tickTime = clock();
  let emissions = 0;
  let tickBatch;
  tickBatch = streamUtils.createAgentDeltaBatcher(() => {
    emissions++;
    if (emissions === 2) tickBatch.cancel();
  }, 32, tickTime.schedule, tickTime.unschedule);
  tickBatch.push({ type: 'text_delta', delta: 'first' });
  tickBatch.push({ type: 'text_delta', delta: 'second' });
  tickTime.advance(32);
  assert.equal(emissions, 2);
  assert.equal(tickTime.timers, 0);

  for (const boundaryEvent of [{ type: 'done' }, { type: 'thinking_delta', delta: 'next kind' }]) {
    const boundaryTime = clock();
    const seen = [];
    let boundaryBatch;
    boundaryBatch = streamUtils.createAgentDeltaBatcher((event) => {
      seen.push(event.delta ?? event.type);
      if (seen.length === 2) boundaryBatch.cancel();
    }, 32, boundaryTime.schedule, boundaryTime.unschedule);
    boundaryBatch.push({ type: 'text_delta', delta: 'first' });
    boundaryBatch.push({ type: 'text_delta', delta: ' pending' });
    boundaryBatch.push(boundaryEvent);
    assert.deepEqual(seen, ['first', ' pending']);
    assert.equal(boundaryTime.timers, 0);
  }
});

function loadApi(fetch, timers = {}) {
  const module = { exports: {} };
  const tokens = new Map([['neptune.access_token', 'stale'], ['neptune.refresh_token', 'refresh']]);
  const source = compile('../lib/api.ts');
  vm.runInNewContext(source, {
    module, exports: module.exports, require: (name) => { assert.equal(name, './agent-stream'); return streamUtils; },
    process: { env: { NODE_ENV: 'production' } }, window: {},
    localStorage: { getItem: (key) => tokens.get(key), setItem: (key, value) => tokens.set(key, value), removeItem: (key) => tokens.delete(key) },
    fetch, AbortController, TextDecoder, console,
    setTimeout: timers.setTimeout ?? setTimeout,
    clearTimeout: timers.clearTimeout ?? clearTimeout,
  });
  return { ...module.exports, tokens };
}

const loadTransport = (fetch, timers) => loadApi(fetch, timers).streamAgentConverse;

test('transport refreshes a rejected token once and decodes UTF-8 split across reads', async () => {
  const requests = [];
  const bytes = new TextEncoder().encode('data:{"type":"text_delta","delta":"你好"}\r\n\r\ndata:{"type":"done"}');
  const stream = loadTransport(async (url, options) => {
    requests.push({ url, authorization: options.headers.Authorization });
    if (url.endsWith('/auth/refresh')) return Response.json({ accessToken: 'valid', refreshToken: 'new-refresh' });
    if (requests.length === 1) return new Response('expired', { status: 401 });
    return eventResponse(new ReadableStream({ start(controller) {
      for (let index = 0; index < bytes.length; index++) controller.enqueue(bytes.slice(index, index + 1));
      controller.close();
    } }));
  });
  const events = [];
  await new Promise((resolve) => stream({ text: 'test' }, (event) => events.push(event), resolve));
  assert.equal(requests.length, 3);
  assert.equal(requests.at(-1).authorization, 'Bearer valid');
  assert.deepEqual(events.map((event) => event.delta ?? event.type), ['你好', 'done']);
});

test('transport cancellation flushes accepted text, cancels its reader and settles once', async () => {
  let cancelled = 0;
  let settled = 0;
  const stream = loadTransport(async () => eventResponse(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data:{"type":"text_delta","delta":"first"}\n\ndata:{"type":"text_delta","delta":" last"}\n\n')); },
    cancel() { cancelled++; },
  })));
  const events = [];
  let handle;
  let stopScheduled = false;
  const finished = new Promise((resolve) => {
    handle = stream({ text: 'test' }, (event) => {
      events.push(event);
      if (!stopScheduled) {
        stopScheduled = true;
        // Allow this network chunk to finish parsing before stopping.
        queueMicrotask(() => handle.cancel());
      }
    }, () => { settled++; resolve(); });
  });
  // Even a response body which does not propagate fetch's abort must be released.
  let timeout;
  try {
    await Promise.race([finished, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('cancellation did not settle')), 500); })]);
  } finally { clearTimeout(timeout); }
  assert.deepEqual(events.map((event) => event.delta), ['first', ' last']);
  assert.equal(cancelled, 1);
  assert.equal(settled, 1);
});

test('shared refresh lets one request abort without cancelling another waiter', async () => {
  let resolveRefresh;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
  let refreshCalls = 0;
  let protectedCalls = 0;
  const { request } = loadApi(async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      refreshCalls++;
      markRefreshStarted();
      return new Promise((resolve) => { resolveRefresh = resolve; });
    }
    protectedCalls++;
    if (options.headers.Authorization === 'Bearer valid') return Response.json({ ok: true });
    return new Response(null, { status: 401 });
  });

  const abort = new AbortController();
  const first = request('/protected', { signal: abort.signal });
  const second = request('/protected');
  await refreshStarted;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(protectedCalls, 2);
  assert.equal(refreshCalls, 1);

  abort.abort();
  await settlesWithin(assert.rejects(first, (error) => error?.name === 'AbortError'), 'aborted refresh waiter did not reject');
  resolveRefresh(Response.json({ accessToken: 'valid', refreshToken: 'next-refresh' }));
  assert.equal((await settlesWithin(second, 'remaining refresh waiter did not finish')).ok, true);
  assert.equal(refreshCalls, 1);
});

test('post-refresh retry keeps the original caller abort signal until it settles', async () => {
  let resolveRetry;
  let markRetryStarted;
  const retryStarted = new Promise((resolve) => { markRetryStarted = resolve; });
  const { request, tokens } = loadApi(async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      return Response.json({ accessToken: 'valid', refreshToken: 'next-refresh' });
    }
    if (options.headers.Authorization === 'Bearer valid') {
      markRetryStarted();
      return new Promise((resolve) => { resolveRetry = resolve; });
    }
    return new Response(null, { status: 401 });
  });

  const abort = new AbortController();
  const pending = request('/protected', { signal: abort.signal });
  await retryStarted;
  abort.abort();
  await settlesWithin(assert.rejects(pending, (error) => error?.name === 'AbortError'), 'post-refresh retry ignored caller abort');
  assert.equal(tokens.get('neptune.access_token'), 'valid');

  resolveRetry(Response.json({ ok: true }));
  await new Promise((resolve) => setImmediate(resolve));
});

test('post-refresh retry remains inside the original total request deadline', async () => {
  const time = clock();
  let resolveRefresh;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
  let resolveRetry;
  let markRetryStarted;
  const retryStarted = new Promise((resolve) => { markRetryStarted = resolve; });
  const { request } = loadApi(async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      markRefreshStarted();
      return new Promise((resolve) => { resolveRefresh = resolve; });
    }
    if (options.headers.Authorization === 'Bearer valid') {
      markRetryStarted();
      return new Promise((resolve) => { resolveRetry = resolve; });
    }
    return new Response(null, { status: 401 });
  }, { setTimeout: time.schedule, clearTimeout: time.unschedule });

  const pending = request('/protected');
  await refreshStarted;
  time.advance(10_000);
  resolveRefresh(Response.json({ accessToken: 'valid', refreshToken: 'next-refresh' }));
  await retryStarted;

  // The nested retry started at t=10s, but the original request still expires at t=5m.
  time.advance(300_000);
  await settlesWithin(assert.rejects(pending, (error) => error?.name === 'TimeoutError'), 'original request deadline was disposed before retry settled');
  assert.equal(time.timers, 0);

  resolveRetry(Response.json({ ok: true }));
  await new Promise((resolve) => setImmediate(resolve));
});

test('stream cancellation settles while its shared refresh remains pending', async () => {
  let resolveRefresh;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
  const stream = loadTransport(async (url) => {
    if (url.endsWith('/auth/refresh')) {
      markRefreshStarted();
      return new Promise((resolve) => { resolveRefresh = resolve; });
    }
    return new Response(null, { status: 401 });
  });
  const events = [];
  let handle;
  const finished = new Promise((resolve) => {
    handle = stream({ text: 'test' }, (event) => events.push(event), resolve);
  });

  await refreshStarted;
  handle.cancel();
  await settlesWithin(finished, 'stream did not settle after cancellation during refresh');
  assert.deepEqual(events, []);

  // Let the independent shared refresh finish so its own deadline timer is released.
  resolveRefresh(Response.json({ accessToken: 'valid', refreshToken: 'next-refresh' }));
  await new Promise((resolve) => setImmediate(resolve));
});

test('refresh deadline preserves credentials, clears the shared attempt and permits retry', async () => {
  const time = clock();
  let refreshCalls = 0;
  const { request, tokens } = loadApi(async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      refreshCalls++;
      if (refreshCalls === 1) return new Promise(() => {});
      return Response.json({ accessToken: 'valid', refreshToken: 'next-refresh' });
    }
    if (options.headers.Authorization === 'Bearer valid') return Response.json({ ok: true });
    return new Response(null, { status: 401 });
  }, { setTimeout: time.schedule, clearTimeout: time.unschedule });

  const first = request('/protected');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(refreshCalls, 1);
  time.advance(15_000);
  await assert.rejects(first, (error) => error?.name === 'AuthRefreshUnavailableError' && error.message === '登录状态刷新超时，请稍后重试。');
  assert.equal(tokens.get('neptune.access_token'), 'stale');
  assert.equal(tokens.get('neptune.refresh_token'), 'refresh');

  assert.equal((await request('/protected')).ok, true);
  assert.equal(refreshCalls, 2);
  assert.equal(tokens.get('neptune.access_token'), 'valid');
  assert.equal(time.timers, 0);
});

test('network and 5xx refresh failures preserve credentials and expose only controlled errors', async () => {
  for (const kind of ['network', 'http']) {
    let refreshBodyCancelled = 0;
    const { request, tokens } = loadApi(async (url) => {
      if (url.endsWith('/auth/refresh')) {
        if (kind === 'network') throw new Error('secret upstream network detail');
        return new Response(new ReadableStream({ cancel() { refreshBodyCancelled++; } }), { status: 503 });
      }
      return new Response(null, { status: 401 });
    });
    await assert.rejects(request('/protected'), (error) => (
      error?.name === 'AuthRefreshUnavailableError'
      && error.message === '登录状态暂时无法刷新，请稍后重试。'
      && !error.message.includes('secret upstream')
    ));
    assert.equal(tokens.get('neptune.access_token'), 'stale');
    assert.equal(tokens.get('neptune.refresh_token'), 'refresh');
    assert.equal(refreshBodyCancelled, kind === 'http' ? 1 : 0);
  }
});

test('explicit refresh rejection clears credentials unless the caller already aborted', async () => {
  const rejected = loadApi(async (url) => (
    url.endsWith('/auth/refresh')
      ? new Response(null, { status: 401 })
      : new Response(null, { status: 401 })
  ));
  await assert.rejects(rejected.request('/protected'), (error) => error?.status === 401);
  assert.equal(rejected.tokens.has('neptune.access_token'), false);
  assert.equal(rejected.tokens.has('neptune.refresh_token'), false);

  let resolveRefresh;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => { markRefreshStarted = resolve; });
  const aborted = loadApi(async (url) => {
    if (!url.endsWith('/auth/refresh')) return new Response(null, { status: 401 });
    markRefreshStarted();
    return new Promise((resolve) => { resolveRefresh = resolve; });
  });
  const controller = new AbortController();
  const pending = aborted.request('/protected', { signal: controller.signal });
  await refreshStarted;
  resolveRefresh(new Response(null, { status: 401 }));
  controller.abort();
  await assert.rejects(pending, (error) => error?.name === 'AbortError');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(aborted.tokens.get('neptune.access_token'), 'stale');
  assert.equal(aborted.tokens.get('neptune.refresh_token'), 'refresh');
});

test('terminal done closes an open body and drops later events in the same chunk', async () => {
  let cancelled = 0;
  const response = eventResponse(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data:{"type":"done"}\n\ndata:{"type":"text_delta","delta":"late"}\n\n'));
    },
    cancel() { cancelled++; },
  }));
  const stream = loadTransport(async () => response);
  const events = [];
  let settled = 0;
  await settlesWithin(new Promise((resolve) => {
    stream({ text: 'test' }, (event) => events.push(event), () => { settled++; resolve(); });
  }), 'terminal done did not settle');
  assert.deepEqual(events.map((event) => event.delta ?? event.type), ['done']);
  assert.equal(cancelled, 1);
  assert.equal(settled, 1);
  assert.equal(response.body.locked, false);
});

test('EOF without done preserves partial text and emits one visible terminal failure', async () => {
  const stream = loadTransport(async () => eventResponse('data:{"type":"text_delta","delta":"partial"}\n\n'));
  const events = [];
  await settlesWithin(new Promise((resolve) => stream({ text: 'test' }, (event) => events.push(event), resolve)));
  assert.equal(events[0].delta, 'partial');
  assert.match(events[1].delta, /连接提前结束/);
  assert.equal(events[2].type, 'done');
  assert.equal(events.filter((event) => event.type === 'done').length, 1);
});

test('HTTP and non-SSE responses are cancelled without waiting for their body', async () => {
  for (const scenario of [
    { status: 503, contentType: 'text/plain', expected: /HTTP 503/ },
    { status: 200, contentType: 'application/json', expected: /无效的流式响应/ },
  ]) {
    let cancelled = 0;
    const response = new Response(new ReadableStream({ cancel() { cancelled++; } }), {
      status: scenario.status,
      headers: { 'Content-Type': scenario.contentType },
    });
    const stream = loadTransport(async () => response);
    const events = [];
    await settlesWithin(new Promise((resolve) => stream({ text: 'test' }, (event) => events.push(event), resolve)));
    assert.match(events[0].delta, scenario.expected);
    assert.equal(events.at(-1).type, 'done');
    assert.equal(events.filter((event) => event.type === 'done').length, 1);
    assert.equal(cancelled, 1);
    assert.equal(response.body.locked, false);
  }
});

test('keepalive traffic resets the stream idle deadline before a dead body is cancelled', async () => {
  const time = clock();
  let source;
  let cancelled = 0;
  const response = eventResponse(new ReadableStream({
    start(controller) { source = controller; },
    cancel() { cancelled++; },
  }));
  const stream = loadTransport(async () => response, { setTimeout: time.schedule, clearTimeout: time.unschedule });
  const events = [];
  let settled = 0;
  const finished = new Promise((resolve) => {
    stream({ text: 'test' }, (event) => events.push(event), () => { settled++; resolve(); });
  });
  await new Promise((resolve) => setImmediate(resolve));

  time.advance(59_000);
  source.enqueue(new TextEncoder().encode(': keepalive\n\n'));
  await new Promise((resolve) => setImmediate(resolve));
  time.advance(118_999);
  assert.equal(settled, 0);

  time.advance(119_000);
  await settlesWithin(finished, 'idle stream did not settle');
  assert.match(events[0].delta, /长时间无响应/);
  assert.equal(events.at(-1).type, 'done');
  assert.equal(cancelled, 1);
  assert.equal(settled, 1);
  assert.equal(response.body.locked, false);
  assert.equal(time.timers, 0);
});
