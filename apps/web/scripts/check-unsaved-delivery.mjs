import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(readFileSync(new URL('../components/workstation/use-unsaved-delivery.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture() {
  const values = []; let cursor = 0; let effects = []; let cleanups = [];
  const documentListeners = new Map(); const windowListeners = new Map();
  const prompts = []; const routes = []; const external = []; const errors = [];
  let assignmentFailure = false;
  const router = { push: (path) => routes.push(path) };
  class Element {
    constructor(attributes = {}, anchor = null) { this.attributes = attributes; this.anchor = anchor; }
    closest() { return this.anchor ?? this; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    getAttribute(name) { return this.attributes[name] ?? null; }
  }
  const location = new URL('http://localhost:3000/workstation/tasks/task-1');
  location.assign = (href) => {
    if (assignmentFailure) throw new Error('navigation unavailable');
    external.push(href);
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, URL, Element,
    document: {
      addEventListener: (name, callback) => documentListeners.set(name, callback),
      removeEventListener: (name) => documentListeners.delete(name),
    },
    window: { location,
      addEventListener: (name, callback) => windowListeners.set(name, callback),
      removeEventListener: (name) => windowListeners.delete(name),
    },
    require: (name) => {
      if (name === 'react') return {
        useRef: (value) => { const i = cursor++; return values[i] ??= { current: value }; },
        useCallback: (callback) => callback,
        useEffect: (effect) => effects.push(effect),
      };
      if (name === 'next/navigation') return { useRouter: () => router };
      if (name === '@/components/ui/confirm-dialog') return {
        confirmDialog: (options) => new Promise((resolve) => prompts.push({ options, resolve })),
      };
      if (name === '@/components/ui/toast') return { toast: { error: (message) => errors.push(message) } };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  function render(dirty, busy = false) {
    cleanups.forEach((cleanup) => cleanup?.()); cleanups = []; effects = []; cursor = 0;
    const requestClose = module.exports.useUnsavedDelivery(dirty, busy);
    cleanups = effects.map((effect) => effect());
    return requestClose;
  }
  function click(attributes, overrides = {}) {
    const anchor = new Element(attributes);
    const event = { target: new Element({}, anchor), button: 0, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; }, ...overrides };
    documentListeners.get('click')?.(event);
    return event;
  }
  async function answer(value) { prompts.at(-1).resolve(value); await Promise.resolve(); await Promise.resolve(); }
  return { render, click, answer, routes, external, prompts, errors, documentListeners, windowListeners,
    failAssignment: () => { assignmentFailure = true; },
    unmount: () => { cleanups.forEach((cleanup) => cleanup?.()); cleanups = []; } };
}

test('internal anchor navigation waits for discard approval and repeated clicks cannot pre-navigate', async () => {
  const f = fixture(); f.render(true);
  const first = f.click({ href: '/studio/native?taskId=task-1#canvas' });
  const second = f.click({ href: '/chat' });
  assert.equal(first.defaultPrevented, true); assert.equal(first.stopped, true);
  assert.equal(second.defaultPrevented, true);
  assert.equal(f.prompts.length, 1); assert.deepEqual(f.routes, []);
  await f.answer(true);
  assert.deepEqual(f.routes, ['/studio/native?taskId=task-1#canvas']);
  f.unmount();
});

test('cancel keeps the draft, while an approved external link performs only its requested navigation', async () => {
  const f = fixture(); f.render(true);
  f.click({ href: '/workstation' }); await f.answer(false);
  assert.deepEqual(f.routes, []);
  f.click({ href: 'https://docs.example.test/guide' });
  assert.deepEqual(f.external, []);
  await f.answer(true);
  assert.deepEqual(f.external, ['https://docs.example.test/guide']);
  assert.deepEqual(f.routes, []); f.unmount();
});

test('alternate window gestures, downloads, same-page hashes and non-HTTP links retain native behavior', () => {
  const f = fixture(); f.render(true);
  for (const [attributes, overrides] of [
    [{ href: '/chat' }, { ctrlKey: true }], [{ href: '/chat' }, { metaKey: true }],
    [{ href: '/chat' }, { altKey: true }], [{ href: '/chat' }, { shiftKey: true }],
    [{ href: '/chat' }, { button: 1 }], [{ href: '/chat', target: '_blank' }, {}],
    [{ href: '/report.md', download: '' }, {}], [{ href: '#artifacts' }, {}],
    [{ href: '/workstation/tasks/task-1#artifacts' }, {}], [{ href: 'mailto:team@example.test' }, {}],
  ]) assert.equal(f.click(attributes, overrides).defaultPrevented, false);
  assert.equal(f.prompts.length, 0); f.unmount();
});

test('saving blocks navigation and a stale confirmation cannot navigate after save starts or unmount', async () => {
  const f = fixture(); f.render(true, true);
  assert.equal(f.click({ href: '/chat' }).defaultPrevented, true);
  assert.equal(f.prompts.length, 0);
  f.render(true, false); f.click({ href: '/chat' });
  f.render(true, true); await f.answer(true);
  assert.deepEqual(f.routes, []);
  f.render(true, false); f.click({ href: '/workstation' });
  f.unmount(); await f.answer(true);
  assert.deepEqual(f.routes, []);
});

test('clean drafts use native navigation and dirty or saving drafts retain browser-unload protection', () => {
  const f = fixture(); let leaves = 0;
  const close = f.render(false);
  void close(() => leaves++);
  assert.equal(leaves, 1); assert.equal(f.documentListeners.size, 0);
  f.render(true);
  const event = { preventDefault() { this.prevented = true; } };
  f.windowListeners.get('beforeunload')(event);
  assert.equal(event.prevented, true); assert.equal(event.returnValue, '');
  f.render(false, true); assert.equal(f.windowListeners.has('beforeunload'), true);
  f.render(false); assert.equal(f.windowListeners.has('beforeunload'), false);
  f.unmount();
});

test('approved external navigation bypasses only its own unload warning', async () => {
  const f = fixture(); f.render(true);
  f.click({ href: 'https://docs.example.test/guide' }); await f.answer(true);
  const approvedUnload = { preventDefault() { this.prevented = true; } };
  f.windowListeners.get('beforeunload')(approvedUnload);
  assert.equal(approvedUnload.prevented, undefined);
  const subsequentUnload = { preventDefault() { this.prevented = true; } };
  f.windowListeners.get('beforeunload')(subsequentUnload);
  assert.equal(subsequentUnload.prevented, true);
  assert.equal(subsequentUnload.returnValue, '');
  f.unmount();
});

test('pageshow restores unload protection even if an external approval was not consumed', async () => {
  const f = fixture(); f.render(true);
  f.click({ href: 'https://docs.example.test/guide' }); await f.answer(true);
  f.windowListeners.get('pageshow')({ persisted: true });
  const event = { preventDefault() { this.prevented = true; } };
  f.windowListeners.get('beforeunload')(event);
  assert.equal(event.prevented, true);
  f.unmount(); assert.equal(f.windowListeners.size, 0);
});

test('failed external assignment is handled and cannot disable later draft warnings', async () => {
  const f = fixture(); f.render(true); f.failAssignment();
  f.click({ href: 'https://docs.example.test/guide' }); await f.answer(true);
  assert.deepEqual(f.external, []); assert.equal(f.errors.length, 1);
  const event = { preventDefault() { this.prevented = true; } };
  f.windowListeners.get('beforeunload')(event);
  assert.equal(event.prevented, true);
  f.unmount();
});
