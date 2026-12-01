import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}

function modalFixture() {
  const listeners = new Map();
  const document = {
    body: { style: { overflow: 'auto' } }, activeElement: null,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); },
  };
  const module = { exports: {} };
  vm.runInNewContext(compile('../lib/modal-layer.ts'), {
    module, exports: module.exports, document,
    getComputedStyle: (element) => ({ visibility: element.visibility ?? 'visible' }),
  });
  function element(options = {}) {
    const result = {
      style: {}, isConnected: true, tabIndex: 0, children: [],
      matches: () => Boolean(result.disabled),
      closest: () => result.hidden || result.inert ? result : null,
      getClientRects: () => result.hidden ? [] : [{}],
      contains: (target) => target === result || result.children.some((child) => child.contains(target)),
      querySelectorAll: () => result.children,
      focus: () => {
        document.activeElement = result;
        listeners.get('focusin')?.({ target: result });
      }, ...options,
    };
    return result;
  }
  function key(name, options = {}) {
    const event = { key: name, defaultPrevented: false, isComposing: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...options };
    listeners.get('keydown')?.(event);
    return event;
  }
  return { ...module.exports, document, element, key, listeners };
}

test('nested confirmation owns Escape, stays above the editor and restores editor focus', () => {
  const f = modalFixture();
  const trigger = f.element(); trigger.focus();
  const input = f.element();
  const editor = f.element({ children: [input] });
  const editorOverlay = f.element();
  let editorCloses = 0; let confirmCloses = 0;
  const removeEditor = f.attachModalLayer(editor, editorOverlay, () => editorCloses++, input);
  const cancel = f.element(); const accept = f.element();
  const confirmation = f.element({ children: [cancel, accept] });
  const confirmationOverlay = f.element();
  const removeConfirmation = f.attachModalLayer(confirmation, confirmationOverlay, () => confirmCloses++, cancel);
  assert.ok(Number(confirmationOverlay.style.zIndex) > Number(editorOverlay.style.zIndex));
  assert.equal(f.document.activeElement, cancel);
  f.key('Escape');
  assert.equal(confirmCloses, 1); assert.equal(editorCloses, 0);
  removeConfirmation();
  assert.equal(f.document.activeElement, input);
  assert.equal(f.document.body.style.overflow, 'hidden');
  removeEditor();
  assert.equal(f.document.activeElement, trigger);
  assert.equal(f.document.body.style.overflow, 'auto');
  assert.equal(f.listeners.size, 0);
});

test('Tab wraps only through visible enabled controls and focus cannot escape to the page', () => {
  const f = modalFixture();
  const first = f.element(); const last = f.element();
  const panel = f.element({ children: [f.element({ hidden: true }), first,
    f.element({ disabled: true }), f.element({ inert: true }), last, f.element({ visibility: 'hidden' })] });
  const remove = f.attachModalLayer(panel, f.element(), () => {});
  assert.equal(f.document.activeElement, first);
  first.focus(); assert.equal(f.key('Tab', { shiftKey: true }).defaultPrevented, true);
  assert.equal(f.document.activeElement, last);
  assert.equal(f.key('Tab').defaultPrevented, true);
  assert.equal(f.document.activeElement, first);
  f.element().focus(); assert.equal(f.document.activeElement, first);
  remove();
});

test('empty dialogs retain keyboard focus and IME Escape does not dismiss them', () => {
  const f = modalFixture(); const panel = f.element({ tabIndex: -1 });
  let closes = 0;
  const remove = f.attachModalLayer(panel, f.element(), () => closes++);
  assert.equal(f.document.activeElement, panel);
  assert.equal(f.key('Tab').defaultPrevented, true);
  f.key('Escape', { isComposing: true }); assert.equal(closes, 0);
  f.key('Escape', { defaultPrevented: true }); assert.equal(closes, 0);
  f.key('Escape'); assert.equal(closes, 1);
  remove(); remove();
});

test('removing a background dialog does not steal top dialog focus or release its scroll lock', () => {
  const f = modalFixture();
  const removeFirst = f.attachModalLayer(f.element(), f.element(), () => {});
  const input = f.element(); const top = f.element({ children: [input] });
  const removeTop = f.attachModalLayer(top, f.element(), () => {});
  removeFirst();
  assert.equal(f.document.activeElement, input);
  assert.equal(f.document.body.style.overflow, 'hidden');
  removeTop(); assert.equal(f.document.body.style.overflow, 'auto');
});

function confirmationFixture() {
  const values = []; const cleanups = []; let cursor = 0; let mounted = false;
  const jsx = (type, props, key) => ({ type, props, key });
  const react = {
    createContext: () => ({ Provider: 'provider' }),
    useCallback: (fn) => fn, useContext: () => null, useId: () => 'description',
    useRef: (value) => { const i = cursor++; return values[i] ??= { current: value }; },
    useState: (value) => {
      const i = cursor++; if (!(i in values)) values[i] = value;
      return [values[i], (next) => { values[i] = next; }];
    },
    useEffect: (effect) => { if (!mounted) cleanups.push(effect()); },
  };
  const module = { exports: {} };
  vm.runInNewContext(compile('../components/ui/confirm-dialog.tsx'), {
    module, exports: module.exports,
    require: (name) => name === 'react' ? react : name === 'react/jsx-runtime' ? { jsx, jsxs: jsx }
      : { ResponsiveModal: 'modal', ModalBody: 'body', ModalFooter: 'footer' },
  });
  return {
    render() { cursor = 0; const result = module.exports.ConfirmProvider({ children: null }); mounted = true; return result; },
    unmount() { cleanups.forEach((cleanup) => cleanup?.()); },
  };
}

test('overlapping confirmation requests fail closed without abandoning the first caller', async () => {
  const f = confirmationFixture();
  const provider = f.render();
  const first = provider.props.value('Discard draft?');
  assert.equal(await provider.props.value('Discard another draft?'), false);
  const pending = f.render().props.children[1];
  assert.equal(pending.props.title, 'Discard draft?');
  pending.props.onClose();
  assert.equal(await first, false);
  f.unmount();
});

test('provider unmount resolves pending confirmations as cancelled', async () => {
  const f = confirmationFixture(); const provider = f.render();
  const result = provider.props.value('Delete?');
  f.unmount(); assert.equal(await result, false);
});

test('command palette Enter waits for IME composition and Ctrl/Cmd+K toggles', () => {
  const values = []; const routes = []; let cursor = 0; let bindings = []; let toggles = 0; let hides = 0;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useId: () => 'palette-list', useMemo: (fn) => fn(), useEffect: () => {},
    useRef: (value) => { const i = cursor++; return values[i] ??= { current: value }; },
    useState: (value) => {
      const i = cursor++; if (!(i in values)) values[i] = value;
      return [values[i], (next) => { values[i] = typeof next === 'function' ? next(values[i]) : next; }];
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compile('../components/command-palette.tsx'), {
    module, exports: module.exports, document: {},
    require: (name) => {
      if (name === 'react') return react;
      if (name === 'react-dom') return { createPortal: (content) => content };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'next/navigation') return { useRouter: () => ({ push: (href) => routes.push(href) }) };
      if (name === 'next-intl') return { useTranslations: () => (key) => key };
      if (name === '@/hooks/use-shortcuts') return { useShortcuts: (value) => { bindings = value; }, modKeyLabel: () => 'Ctrl' };
      if (name === '@/hooks/use-command-palette') return {
        usePaletteState: () => ({ open: true, show: () => {}, hide: () => hides++, toggle: () => toggles++ }),
        useRecentEntities: () => [],
      };
      return {};
    },
  });
  function inputOf(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'input') return node;
    for (const child of [node.props?.children].flat(Infinity)) {
      const input = inputOf(child); if (input) return input;
    }
    return null;
  }
  const render = () => { cursor = 0; return inputOf(module.exports.CommandPalette()); };
  render().props.onChange({ target: { value: '模型连接' } });
  const input = render(); let prevented = 0;
  const enter = (nativeEvent) => input.props.onKeyDown({ key: 'Enter', nativeEvent, preventDefault: () => prevented++ });
  enter({ isComposing: true, keyCode: 13 });
  enter({ isComposing: false, keyCode: 229 });
  assert.deepEqual(routes, []); assert.equal(hides, 0); assert.equal(prevented, 0);
  enter({ isComposing: false, keyCode: 13 });
  assert.deepEqual(routes, [`/search?q=${encodeURIComponent('模型连接')}`]);
  assert.equal(hides, 1); assert.equal(prevented, 1);
  bindings.find((binding) => binding.key === 'k').handler(); assert.equal(toggles, 1);
  assert.equal(input.props.role, 'combobox');
  assert.equal(input.props['aria-activedescendant'], 'palette-list-0');
});
