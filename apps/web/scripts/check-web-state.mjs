import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function compile(relativePath, jsx = ts.JsxEmit.Preserve) {
  return ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), {
    compilerOptions: {
      esModuleInterop: true,
      jsx,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
}

function loadPolling() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/use-polling.ts'), {
    module,
    exports: module.exports,
    require: (name) => {
      assert.equal(name, 'react');
      return require('react');
    },
  });
  return module.exports;
}

function loadLatestRequest() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/latest-request.ts'), {
    module,
    exports: module.exports,
    AbortController,
  });
  return module.exports;
}

function loadPollLoop() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/poll-loop.ts'), {
    module,
    exports: module.exports,
    clearTimeout,
    setTimeout,
  });
  return module.exports;
}

function genscapeHarness(url = 'http://localhost:3033/canvas') {
  const module = { exports: {} };
  const timers = new Map();
  const requests = [];
  const states = [];
  let timerId = 0;
  vm.runInNewContext(compile('../lib/genscape-connection.ts'), {
    module, exports: module.exports, AbortController, URL,
    setTimeout(fn, delay) {
      timers.set(++timerId, { fn, delay });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: (path, options) => {
      assert.equal(path, '/api/genscape/status');
      assert.equal(options.credentials, 'omit');
      const response = deferred();
      requests.push({ ...response, signal: options.signal });
      return response.promise;
    },
  });
  return {
    monitor: module.exports.createGenscapeMonitor(url, 'http://localhost:3000', (result) => states.push(result.status)),
    requests, states, timers,
    advance(delay) {
      assert.equal(timers.size, 1);
      const [[id, timer]] = timers;
      assert.equal(timer.delay, delay);
      timers.delete(id);
      timer.fn();
    },
    respond(status) {
      requests.at(-1).resolve({ ok: true, json: async () => ({ status }) });
    },
  };
}

function loadEvalRunState() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/eval-run-state.ts'), {
    module,
    exports: module.exports,
  });
  return module.exports;
}

function loadEmailCampaignState() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/email-campaign-state.ts'), {
    module,
    exports: module.exports,
  });
  return module.exports;
}

function loadShellBootstrap() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/shell-bootstrap.ts'), {
    module,
    exports: module.exports,
  });
  return module.exports;
}

function loadFlagSession() {
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/flag-session.ts'), {
    module,
    exports: module.exports,
    TextDecoder,
    atob,
  });
  return module.exports;
}

function loadFlagCache() {
  const module = { exports: {} };
  const flagSession = loadFlagSession();
  vm.runInNewContext(compile('../lib/flag-cache.ts'), {
    module,
    exports: module.exports,
    require: (name) => {
      assert.equal(name, './flag-session');
      return flagSession;
    },
    TextEncoder,
    crypto: webcrypto,
  });
  return module.exports;
}

function loadFlagController(tokenRef, evaluateFlags) {
  const module = { exports: {} };
  const listeners = new Map();
  const storage = memoryStorage();
  const warnings = [];
  const window = {
    addEventListener(type, listener) {
      const group = listeners.get(type) ?? new Set();
      group.add(listener);
      listeners.set(type, group);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  vm.runInNewContext(compile('../lib/flag-controller.ts'), {
    module,
    exports: module.exports,
    require: (name) => {
      if (name === './api') {
        return { api: { evaluateFlags }, AUTH_CHANGE_EVENT: 'neptune:auth-change', getToken: () => tokenRef.current };
      }
      if (name === './flag-cache') return loadFlagCache();
      if (name === './flag-session') return loadFlagSession();
      assert.fail(`Unexpected dependency: ${name}`);
    },
    window,
    localStorage: storage,
    clearTimeout,
    console: { warn: (...args) => warnings.push(args) },
    setTimeout,
  });
  return {
    ...module.exports,
    emit(type, event = new Event(type)) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
    storage,
    warnings,
  };
}

function loadApi() {
  const module = { exports: {} };
  const tokens = new Map();
  const events = [];
  const window = {
    dispatchEvent(event) {
      events.push(event.type);
      return true;
    },
  };
  vm.runInNewContext(compile('../lib/api.ts'), {
    module,
    exports: module.exports,
    require: (name) => {
      assert.equal(name, './agent-stream');
      return { createAgentDeltaBatcher() {}, createSseParser() {} };
    },
    process: { env: { NODE_ENV: 'production' } },
    window,
    localStorage: {
      getItem: (key) => tokens.get(key) ?? null,
      setItem: (key, value) => tokens.set(key, value),
      removeItem: (key) => tokens.delete(key),
    },
    fetch,
    AbortController,
    Event,
    Response,
    TextDecoder,
    clearTimeout,
    console,
    setTimeout,
  });
  return { ...module.exports, events, tokens };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

async function waitFor(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail(message);
}

test('Studio automatically recovers from cold startup with bounded backoff and slower online checks', async () => {
  const h = genscapeHarness();
  const first = h.monitor.check(true);
  h.respond('offline');
  await first;
  assert.deepEqual(h.states, ['checking', 'offline']);
  for (const [index, delay] of [2000, 4000, 8000, 16000, 30000, 30000].entries()) {
    h.advance(delay);
    h.respond(index === 5 ? 'online' : 'offline');
    await waitFor(() => h.states.length === index + 3, 'automatic probe did not publish');
  }
  assert.equal(h.states.at(-1), 'online');
  h.advance(30000);
  h.respond('unknown'); // Unexpected responses follow the same recovery policy as network failures.
  await waitFor(() => h.states.at(-1) === 'offline', 'invalid status was accepted');
  h.advance(2000);
  h.respond('online');
  await waitFor(() => h.states.at(-1) === 'online', 'automatic recovery did not publish');
  h.monitor.pause();
  assert.equal(h.timers.size, 0);
});

test('Studio coalesces repeated checks and ignores late offline responses after a tab resumes', async () => {
  const h = genscapeHarness();
  const first = h.monitor.check(true);
  await h.monitor.check(true);
  assert.equal(h.requests.length, 1);
  h.monitor.pause();
  assert.equal(h.requests[0].signal.aborted, true);
  const second = h.monitor.check();
  h.respond('online');
  await second;
  h.requests[0].reject(new Error('obsolete failure'));
  await first;
  assert.deepEqual(h.states, ['checking', 'online']);
  h.monitor.pause();
  assert.equal(h.timers.size, 0);
});

test('Studio times out a stuck probe and schedules recovery', async () => {
  const h = genscapeHarness();
  const check = h.monitor.check();
  const request = h.requests[0];
  request.signal.addEventListener('abort', () => request.reject(new Error('aborted')));
  h.advance(8000);
  await check;
  assert.deepEqual(h.states, ['offline']);
  h.advance(2000);
  h.respond('online');
  await waitFor(() => h.states.at(-1) === 'online', 'timed-out service never recovered');
  h.monitor.pause();
});

test('Studio reports a missing or same-origin deployment without polling it', async () => {
  for (const url of ['', 'http://localhost:3000/canvas']) {
    const h = genscapeHarness(url);
    await h.monitor.check();
    assert.deepEqual(h.states, ['offline']);
    assert.equal(h.requests.length, 0);
    assert.equal(h.timers.size, 0);
  }
});

test('polling coalesces overlapping triggers and keeps loading through one trailing refresh', async () => {
  const { createPollingCoordinator } = loadPolling();
  const requests = [];
  const values = [];
  const loading = [];
  const coordinator = createPollingCoordinator(
    () => {
      const request = deferred();
      requests.push(request);
      return request.promise;
    },
    {
      onError: (error) => assert.fail(error),
      onLoadingChange: (value) => loading.push(value),
      onValue: (value) => values.push(value),
    },
  );

  coordinator.trigger();
  coordinator.trigger();
  coordinator.trigger();
  assert.equal(requests.length, 1);
  assert.deepEqual(loading, [true]);

  requests[0].resolve('first');
  await settle();
  assert.equal(requests.length, 2);
  assert.deepEqual(values, ['first']);
  assert.deepEqual(loading, [true]);

  requests[1].resolve('fresh');
  await settle();
  assert.deepEqual(values, ['first', 'fresh']);
  assert.deepEqual(loading, [true, false]);
});

test('stopped polling generations cannot overwrite a newer generation', async () => {
  const { createPollingCoordinator } = loadPolling();
  const oldRequest = deferred();
  const newRequest = deferred();
  const values = [];
  const handlers = {
    onError: (error) => assert.fail(error),
    onLoadingChange() {},
    onValue: (value) => values.push(value),
  };
  const oldGeneration = createPollingCoordinator(() => oldRequest.promise, handlers);
  oldGeneration.trigger();
  oldGeneration.stop();
  const newGeneration = createPollingCoordinator(() => newRequest.promise, handlers);
  newGeneration.trigger();

  newRequest.resolve('new');
  await settle();
  oldRequest.resolve('old');
  await settle();
  assert.deepEqual(values, ['new']);
});

test('a queued polling refresh retries after failure without dropping loading state', async () => {
  const { createPollingCoordinator } = loadPolling();
  const requests = [];
  const errors = [];
  const loading = [];
  const values = [];
  const coordinator = createPollingCoordinator(() => {
    const request = deferred();
    requests.push(request);
    return request.promise;
  }, {
    onError: (error) => errors.push(error.message),
    onLoadingChange: (value) => loading.push(value),
    onValue: (value) => values.push(value),
  });
  coordinator.trigger();
  coordinator.trigger();
  requests[0].reject(new Error('temporary'));
  await settle();
  assert.deepEqual(errors, ['temporary']);
  assert.equal(requests.length, 2);
  assert.deepEqual(loading, [true]);

  requests[1].resolve('recovered');
  await settle();
  assert.deepEqual(values, ['recovered']);
  assert.deepEqual(loading, [true, false]);
});

test('fallback polling is single-flight and cannot reschedule after stop', async () => {
  const { createPollLoop } = loadPollLoop();
  const requests = [];
  const timers = [];
  const scheduler = {
    clear(timer) {
      timer.cleared = true;
    },
    set(callback, delayMs) {
      const timer = { callback, cleared: false, delayMs };
      timers.push(timer);
      return timer;
    },
  };
  const loop = createPollLoop(() => {
    const request = deferred();
    requests.push(request);
    return request.promise;
  }, 4_000, scheduler);

  loop.start();
  loop.start();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delayMs, 4_000);

  timers[0].callback();
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(timers.length, 1);

  requests[0].resolve();
  await settle();
  assert.equal(timers.length, 2);

  timers[1].callback();
  await settle();
  assert.equal(requests.length, 2);
  loop.stop();
  requests[1].resolve();
  await settle();
  assert.equal(timers.length, 2);

  const stoppedLoop = createPollLoop(
    () => {
      assert.fail('a stopped fallback timer started a request');
    },
    4_000,
    scheduler,
  );
  stoppedLoop.start();
  const stoppedTimer = timers.at(-1);
  stoppedLoop.stop();
  assert.equal(stoppedTimer.cleared, true);
  stoppedTimer.callback();
  await settle();
});

test('eval run snapshots cannot regress a terminal run back to running', () => {
  const { mergeEvalRunSnapshot, mergeEvalRunUpdates } = loadEvalRunState();
  const current = [
    { id: 'done-run', status: 'done', passed: 4 },
    { id: 'active-run', status: 'running', passed: 0 },
  ];
  const polled = mergeEvalRunUpdates(current, [
    { id: 'done-run', status: 'running', passed: 0 },
    { id: 'active-run', status: 'failed', passed: 1 },
  ]);
  assert.equal(polled[0].status, 'done');
  assert.equal(polled[0].passed, 4);
  assert.equal(polled[1].status, 'failed');
  assert.equal(polled[1].passed, 1);

  const staleList = mergeEvalRunSnapshot(polled, [
    { id: 'done-run', status: 'running', passed: 0 },
    { id: 'active-run', status: 'running', passed: 0 },
  ]);
  assert.equal(staleList[0].status, 'done');
  assert.equal(staleList[1].status, 'failed');
});

test('email campaign states expose safe actions and poll only active delivery', () => {
  const { canLaunchEmailCampaign, emailCampaignStatus, shouldPollEmailCampaigns } = loadEmailCampaignState();
  assert.equal(emailCampaignStatus('sending').label, '发送中');
  assert.equal(emailCampaignStatus('paused').label, '已暂停');
  assert.equal(emailCampaignStatus('failed').label, '发送失败');
  assert.equal(canLaunchEmailCampaign('draft'), true);
  assert.equal(canLaunchEmailCampaign('scheduled'), true);
  assert.equal(canLaunchEmailCampaign('paused'), true);
  assert.equal(canLaunchEmailCampaign('failed'), false);
  assert.equal(shouldPollEmailCampaigns([{ status: 'draft' }, { status: 'sent' }]), false);
  assert.equal(shouldPollEmailCampaigns([{ status: 'paused' }, { status: 'sending' }]), true);
});

test('shell bootstrap keeps a valid session when the balance read fails', async () => {
  const { startShellBootstrap } = loadShellBootstrap();
  const identity = deferred();
  const balance = deferred();
  const events = [];
  const stop = startShellBootstrap({
    loadIdentity: () => identity.promise,
    loadBalance: () => balance.promise,
    hasCredentials: () => true,
    onIdentity: (value) => events.push(['identity', value.email]),
    onBalance: (value) => events.push(['balance', value.credits]),
    onIdentityError: () => events.push(['identity-error']),
    onBalanceError: () => events.push(['balance-error']),
    onSignedOut: () => events.push(['signed-out']),
  });
  identity.resolve({ email: 'valid@example.test' });
  balance.reject(new Error('503'));
  await settle();
  assert.deepEqual(events, [['identity', 'valid@example.test'], ['balance-error']]);
  stop();
});

test('shell bootstrap signs out once only after the request layer clears credentials', async () => {
  const { startShellBootstrap } = loadShellBootstrap();
  const identity = deferred();
  const balance = deferred();
  const events = [];
  let credentials = true;
  startShellBootstrap({
    loadIdentity: () => identity.promise,
    loadBalance: () => balance.promise,
    hasCredentials: () => credentials,
    onIdentity: () => events.push('identity'),
    onBalance: () => events.push('balance'),
    onIdentityError: () => events.push('identity-error'),
    onBalanceError: () => events.push('balance-error'),
    onSignedOut: () => events.push('signed-out'),
  });
  credentials = false;
  balance.reject(new Error('401'));
  identity.reject(new Error('401'));
  await settle();
  assert.deepEqual(events, ['signed-out']);
});

test('latest-request tickets abort superseded work and fence stale completions', () => {
  const { createLatestRequestGuard } = loadLatestRequest();
  const guard = createLatestRequestGuard();
  const first = guard.begin();
  assert.equal(first.signal.aborted, false);
  assert.equal(guard.isCurrent(first), true);

  const second = guard.begin();
  assert.equal(first.signal.aborted, true);
  assert.equal(guard.isCurrent(first), false);
  assert.equal(guard.isCurrent(second), true);
  guard.finish(first);
  assert.equal(guard.isCurrent(second), true);
  guard.finish(second);
  assert.equal(guard.isCurrent(second), true);
});

test('latest-request cancellation invalidates the active ticket and identifies abort failures', () => {
  const { createLatestRequestGuard, isAbortError } = loadLatestRequest();
  const guard = createLatestRequestGuard();
  const ticket = guard.begin();
  guard.cancel();
  assert.equal(ticket.signal.aborted, true);
  assert.equal(guard.isCurrent(ticket), false);
  assert.equal(isAbortError(Object.assign(new Error('cancelled'), { name: 'AbortError' })), true);
  assert.equal(isAbortError(new Error('network')), false);
});

test('latest task runner invalidates debounced drafts and returns only the fresh save result', async () => {
  const { createLatestTaskRunner } = loadLatestRequest();
  const requests = [];
  const values = [];
  const timers = [];
  const scheduler = {
    clear(timer) {
      timer.cleared = true;
    },
    set(callback, delayMs) {
      const timer = { callback, cleared: false, delayMs };
      timers.push(timer);
      return timer;
    },
  };
  const runner = createLatestTaskRunner(
    (input, signal) => {
      const request = deferred();
      requests.push({ input, request, signal });
      return request.promise;
    },
    (value) => values.push(value),
    scheduler,
  );

  runner.schedule('draft-a', 450);
  runner.schedule('draft-b', 450);
  assert.equal(timers.length, 2);
  assert.equal(timers[0].cleared, true);
  timers[0].callback();
  await settle();
  assert.equal(requests.length, 0);

  timers[1].callback();
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input, 'draft-b');

  runner.schedule('draft-c', 450);
  assert.equal(requests[0].signal.aborted, true);
  requests[0].request.resolve('stale-result');
  await settle();
  assert.deepEqual(values, []);

  const save = runner.run('save-snapshot');
  assert.equal(timers[2].cleared, true);
  timers[2].callback();
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].input, 'save-snapshot');
  requests[1].request.resolve('valid-save');
  const outcome = await save;
  assert.equal(outcome.status, 'applied');
  assert.equal(outcome.value, 'valid-save');
  assert.deepEqual(values, ['valid-save']);

  runner.cancel();
});

function jwt(claims) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.signature`;
}

function memoryStorage() {
  const entries = new Map();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

const flag = (key, enabled) => ({ enabled, flagKey: key, reason: 'test', variant: enabled ? 'on' : 'off' });

test('flag cache is isolated by an opaque account scope and rejects malformed payloads', async () => {
  const { readFlagCache, resolveFlagScope, writeFlagCache } = loadFlagCache();
  const storage = memoryStorage();
  const scopeA = await resolveFlagScope(jwt({ sub: 'user-sensitive-a', tenant_id: 'tenant-sensitive-a' }));
  const scopeB = await resolveFlagScope(jwt({ sub: 'user-sensitive-b', tenant_id: 'tenant-sensitive-b' }));
  assert.ok(scopeA);
  assert.ok(scopeB);
  assert.notEqual(scopeA.cacheKey, scopeB.cacheKey);

  const payload = { flags: { checkout: flag('checkout', true) }, savedAt: 123 };
  writeFlagCache(storage, scopeA, payload);
  assert.deepEqual(JSON.parse(JSON.stringify(readFlagCache(storage, scopeA))), payload);
  assert.equal(readFlagCache(storage, scopeB), null);

  for (const [key, value] of storage.entries) {
    assert.equal(`${key}${value}`.includes('user-sensitive-a'), false);
    assert.equal(`${key}${value}`.includes('tenant-sensitive-a'), false);
  }

  storage.setItem(scopeA.cacheKey, JSON.stringify({ scopeHash: scopeA.scopeHash, savedAt: 'now', flags: payload.flags }));
  assert.equal(readFlagCache(storage, scopeA), null);
});

test('flag request tickets are invalidated by account changes and newer requests', () => {
  const { createFlagRequestGuard } = loadFlagSession();
  const guard = createFlagRequestGuard();
  guard.setScope('account-a');
  const accountA = guard.issue('account-a');
  assert.ok(accountA);

  guard.setScope('account-b');
  const accountBFirst = guard.issue('account-b');
  const accountBLatest = guard.issue('account-b');
  assert.equal(guard.isCurrent(accountA), false);
  assert.equal(guard.isCurrent(accountBFirst), false);
  assert.equal(guard.isCurrent(accountBLatest), true);
  guard.setScope(null);
  assert.equal(guard.isCurrent(accountBLatest), false);
  assert.equal(guard.issue('account-b'), null);
});

test('flag controller clears account state and fences a late response across switch and logout', async () => {
  const tokenRef = { current: jwt({ sub: 'user-a', tenant_id: 'tenant-a' }) };
  const requests = [];
  const harness = loadFlagController(tokenRef, () => {
    const request = deferred();
    requests.push(request);
    return request.promise;
  });
  const snapshots = [];
  const controller = harness.createFlagController({
    initialKeys: ['checkout'],
    onSnapshot: (snapshot) => snapshots.push(JSON.parse(JSON.stringify(snapshot))),
  });
  controller.start();
  await waitFor(() => requests.length === 1, 'account A flag request did not start');

  tokenRef.current = jwt({ sub: 'user-b', tenant_id: 'tenant-b' });
  harness.emit('neptune:auth-change');
  assert.deepEqual(snapshots.at(-1), { flags: {}, loading: false });
  await waitFor(() => requests.length === 2, 'account B flag request did not start');
  requests[1].resolve({ checkout: flag('checkout', false) });
  await waitFor(() => snapshots.at(-1)?.flags.checkout?.enabled === false, 'account B flags were not applied');

  requests[0].resolve({ checkout: flag('checkout', true) });
  await settle();
  assert.equal(snapshots.at(-1).flags.checkout.enabled, false);

  tokenRef.current = null;
  harness.emit('neptune:auth-change');
  await settle();
  assert.deepEqual(snapshots.at(-1), { flags: {}, loading: false });
  controller.stop();
});

test('flag controller preserves recovery after a transient evaluation failure', async () => {
  const tokenRef = { current: jwt({ sub: 'user-a', tenant_id: 'tenant-a' }) };
  const requests = [];
  const harness = loadFlagController(tokenRef, () => {
    const request = deferred();
    requests.push(request);
    return request.promise;
  });
  const snapshots = [];
  const controller = harness.createFlagController({
    initialKeys: ['checkout'],
    onSnapshot: (snapshot) => snapshots.push(JSON.parse(JSON.stringify(snapshot))),
  });
  controller.start();
  await waitFor(() => requests.length === 1, 'initial flag request did not start');
  requests[0].reject(new Error('temporary'));
  await waitFor(() => snapshots.at(-1)?.loading === false, 'failed request did not settle');
  assert.equal(harness.warnings.length, 1);

  const retry = controller.refresh();
  await waitFor(() => requests.length === 2, 'flag retry did not start');
  requests[1].resolve({ checkout: flag('checkout', true) });
  await retry;
  assert.equal(snapshots.at(-1).flags.checkout.enabled, true);
  assert.equal(snapshots.at(-1).loading, false);
  controller.stop();
});

test('same-tab access-token changes emit an auth lifecycle event exactly once per change', () => {
  const { AUTH_CHANGE_EVENT, events, setToken } = loadApi();
  assert.equal(AUTH_CHANGE_EVENT, 'neptune:auth-change');
  setToken('account-a', 'refresh-a');
  setToken('account-a', 'refresh-b');
  setToken(null, null);
  assert.deepEqual(events, [AUTH_CHANGE_EVENT, AUTH_CHANGE_EVENT]);
});
