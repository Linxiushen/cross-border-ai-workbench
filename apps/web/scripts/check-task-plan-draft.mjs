import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
function load(path, imports = {}, globals = {}) {
  const module = { exports: {} };
  const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(compiled, {
    module, exports: module.exports, ...globals,
    require(name) { assert.ok(name in imports, `unexpected import ${name}`); return imports[name]; },
  });
  return module.exports;
}
const delivery = load('../lib/workstation-delivery.ts');
const draft = load('../lib/task-plan-draft.ts', { './workstation-delivery': delivery });
const flagSession = load('../lib/flag-session.ts', {}, { atob, TextDecoder });
const identity = { tenantId: 'tenant:one', userId: 'operator:one' };
const baseline = { plan: 'Check source facts, then produce a listing.', goal: 'A verifiable listing.', version: 3 };
const local = { plan: 'Check source facts, then produce a German listing.', goal: baseline.goal };
const key = draft.taskPlanDraftKey(identity, 'task:one');
const plain = (value) => JSON.parse(JSON.stringify(value));
function storage() {
  const values = new Map();
  return {
    values,
    getItem: (item) => values.get(item) ?? null,
    setItem: (item, value) => values.set(item, value),
    removeItem: (item) => values.delete(item),
  };
}

test('plan recovery is partitioned by account, tenant and task; unresolved identity does not persist', () => {
  assert.notEqual(key, draft.taskPlanDraftKey({ ...identity, userId: 'another' }, 'task:one'));
  assert.notEqual(key, draft.taskPlanDraftKey({ ...identity, tenantId: 'another' }, 'task:one'));
  assert.notEqual(key, draft.taskPlanDraftKey(identity, 'another'));
  assert.equal(draft.taskPlanDraftKey(null, 'task'), null);
  assert.equal(draft.taskPlanDraftKey({ ...identity, userId: ' ' }, 'task'), null);
  assert.equal(draft.taskPlanDraftKey(identity, ''), null);
  const disk = storage();
  draft.writeTaskPlanDraft(disk, null, { baseline, local });
  assert.equal(disk.values.size, 0);
});

test('reload restores exact local content and the versioned remote baseline', () => {
  const disk = storage();
  draft.writeTaskPlanDraft(disk, key, { baseline, local });
  const snapshot = draft.readTaskPlanDraft(disk, key);
  assert.deepEqual(plain(snapshot), { baseline, local });
  assert.deepEqual(plain(draft.recoverTaskPlanDraft(snapshot, baseline)), { ...local, conflict: false });
});

test('remote changes require explicit conflict handling and never replace recovered local edits', () => {
  const saved = { baseline, local };
  for (const remote of [
    { ...baseline, plan: 'Fresh remote instructions', version: 4 },
    { ...baseline, goal: 'Fresh remote goal', version: 4 },
    { ...baseline, version: 4 },
  ]) {
    assert.deepEqual(plain(draft.recoverTaskPlanDraft(saved, remote)), { ...local, conflict: true });
  }
  assert.deepEqual(plain(draft.recoverTaskPlanDraft(saved, { ...local, version: 4 })), { ...local, conflict: false });
});

test('invalid, excessive or unavailable storage degrades safely without erasing valid input', () => {
  const disk = storage();
  for (const value of ['invalid JSON', 'null', JSON.stringify({ local }), JSON.stringify({ baseline: { ...baseline, version: -1 }, local }), JSON.stringify({ baseline, local: { ...local, plan: 'x'.repeat(16001) } }), 'x'.repeat(120001)]) {
    disk.setItem(key, value);
    assert.equal(draft.readTaskPlanDraft(disk, key), null);
  }
  const disabled = { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('disabled'); } };
  assert.equal(draft.readTaskPlanDraft(disabled, key), null);
  assert.doesNotThrow(() => draft.writeTaskPlanDraft(disabled, key, { baseline, local }));
  assert.doesNotThrow(() => draft.clearTaskPlanDraft(disabled, key));
  assert.equal(draft.getTaskPlanDraftStorage({ get sessionStorage() { throw new Error('disabled'); } }), null);
});

test('saved or explicitly discarded checkpoints are removed', () => {
  const disk = storage();
  draft.writeTaskPlanDraft(disk, key, { baseline, local });
  draft.clearTaskPlanDraft(disk, key);
  assert.equal(disk.getItem(key), null);
  draft.writeTaskPlanDraft(disk, key, { baseline, local });
  draft.writeTaskPlanDraft(disk, key, { baseline, local: baseline });
  assert.equal(disk.getItem(key), null);
});

// Exercise the actual hook's mount/effect ordering, including delayed remote refreshes.
function hookHarness(disk, initialRemote = baseline, initialIdentity = identity) {
  const slots = [];
  const effects = [];
  const listeners = new Map();
  let index = 0, pendingRender = true, result;
  let remote = initialRemote, editor = { plan: remote.plan, goal: remote.goal }, account = initialIdentity, taskId = 'task:one';
  const changed = (left, right) => !left || left.length !== right.length || left.some((value, i) => !Object.is(value, right[i]));
  const React = {
    useState(initial) {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], (next) => {
        const value = typeof next === 'function' ? next(slots[slot]) : next;
        if (!Object.is(value, slots[slot])) { slots[slot] = value; pendingRender = true; }
      }];
    },
    useRef(initial) { const slot = index++; return slots[slot] ??= { current: initial }; },
    useCallback(callback, dependencies) {
      const slot = index++;
      if (!slots[slot] || changed(slots[slot].dependencies, dependencies)) slots[slot] = { callback, dependencies };
      return slots[slot].callback;
    },
    useEffect(callback, dependencies) {
      const slot = index++;
      if (!slots[slot] || changed(slots[slot].dependencies, dependencies)) {
        const previous = slots[slot];
        slots[slot] = { dependencies, cleanup: previous?.cleanup };
        effects.push(() => { slots[slot].cleanup?.(); slots[slot].cleanup = callback(); });
      }
    },
  };
  const window = {
    sessionStorage: disk,
    addEventListener(name, callback) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(callback); },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
  };
  const token = () => account ? `fixture.${Buffer.from(JSON.stringify({ tenant_id: account.tenantId, sub: account.userId })).toString('base64url')}.fixture` : null;
  const { useTaskPlanDraft } = load('../components/workstation/use-task-plan-draft.ts', {
    react: React,
    '@/lib/api': { getToken: token, AUTH_CHANGE_EVENT: 'auth-change' },
    '@/lib/flag-session': flagSession,
    '@/lib/task-plan-draft': draft,
  }, { window });
  const flush = () => {
    let passes = 0;
    while (pendingRender) {
      assert.ok(++passes < 15, 'hook must settle');
      pendingRender = false; index = 0;
      result = useTaskPlanDraft(taskId, remote, editor, (recovered) => { editor = recovered; pendingRender = true; });
      for (const effect of effects.splice(0)) effect();
    }
  };
  flush();
  return {
    get editor() { return editor; }, get result() { return result; },
    edit(next) { editor = next; pendingRender = true; flush(); },
    refresh(next) { remote = next; pendingRender = true; flush(); },
    clear(next) { result.clearCheckpoint(next); flush(); },
    switchAccount(next) { account = next; for (const callback of listeners.get('auth-change') ?? []) callback(); flush(); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

test('mount recovery cannot be overwritten by the first clean render', () => {
  const disk = storage();
  draft.writeTaskPlanDraft(disk, key, { baseline, local });
  const h = hookHarness(disk);
  assert.deepEqual(plain(h.editor), { ...local, conflict: false });
  assert.equal(h.result.restored, true);
  assert.deepEqual(plain(draft.readTaskPlanDraft(disk, key)), { baseline, local });
  h.unmount();
});

test('dirty refresh retains the original baseline and a later remount signals a conflict', () => {
  const disk = storage();
  const h = hookHarness(disk);
  h.edit(local);
  const fresh = { ...baseline, plan: 'Remote replacement', version: 4 };
  h.refresh(fresh);
  assert.deepEqual(plain(draft.readTaskPlanDraft(disk, key).baseline), baseline);
  h.unmount();
  const next = hookHarness(disk, fresh);
  assert.equal(next.editor.plan, local.plan);
  assert.equal(next.editor.conflict, true);
  next.unmount();
});

test('successful save stays cleared while the canonical remote read is delayed', () => {
  const disk = storage();
  const h = hookHarness(disk);
  h.edit(local);
  const saved = { ...local, version: 4 };
  h.clear(saved);
  h.edit({ plan: saved.plan, goal: saved.goal });
  assert.equal(disk.getItem(key), null);
  h.refresh(saved);
  assert.equal(disk.getItem(key), null);
  h.unmount();
});

test('a clean confirmation version becomes the baseline for the next editing round', () => {
  const disk = storage();
  const h = hookHarness(disk);
  h.edit(local);
  const saved = { ...local, version: 4 };
  h.clear(saved);
  const confirmed = { ...saved, version: 5 };
  h.refresh(confirmed);
  assert.equal(disk.getItem(key), null);
  const nextLocal = { ...local, plan: `${local.plan} Also review the translation.` };
  h.edit(nextLocal);
  assert.deepEqual(plain(draft.readTaskPlanDraft(disk, key).baseline), confirmed);
  h.unmount();
  const returned = hookHarness(disk, confirmed);
  assert.deepEqual(plain(returned.editor), { ...nextLocal, conflict: false });
  returned.unmount();
});

test('accepted navigation discard is not recreated by a late remote refresh', () => {
  const disk = storage();
  const h = hookHarness(disk);
  h.edit(local);
  h.clear();
  h.refresh({ ...baseline, version: 4 });
  assert.equal(disk.getItem(key), null);
  h.unmount();
});

test('account changes never write mounted account inputs into another account scope', () => {
  const disk = storage();
  const h = hookHarness(disk);
  h.edit(local);
  const other = { ...identity, userId: 'other' };
  h.switchAccount(other);
  h.edit({ ...local, goal: 'Edit during the account transition' });
  assert.equal(disk.getItem(draft.taskPlanDraftKey(other, 'task:one')), null);
  assert.deepEqual(plain(draft.readTaskPlanDraft(disk, key).local), local);
  h.unmount();
  const unresolved = hookHarness(disk, baseline, null);
  unresolved.edit(local);
  assert.equal(disk.values.size, 1);
  unresolved.unmount();
});
