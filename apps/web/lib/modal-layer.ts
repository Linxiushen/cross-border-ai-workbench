type ModalLayer = {
  panel: HTMLElement;
  overlay: HTMLElement;
  close: () => void;
  previous: HTMLElement | null;
  last: HTMLElement | null;
};

const layers: ModalLayer[] = [];
let previousOverflow = '';
let sequence = 0;
const selector = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

function visible(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(':disabled') &&
    !element.closest('[hidden], [inert]') && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== 'hidden';
}

function focusable(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(selector)).filter((element) =>
    element.tabIndex >= 0 && visible(element),
  );
}

function focus(layer: ModalLayer, preferred: HTMLElement | null = layer.last) {
  const target = preferred && layer.panel.contains(preferred) && visible(preferred)
    ? preferred : focusable(layer.panel)[0] ?? layer.panel;
  target.focus({ preventScroll: true });
}

function onKey(event: KeyboardEvent) {
  const top = layers.at(-1);
  if (!top || event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    top.close();
  } else if (event.key === 'Tab') {
    const nodes = focusable(top.panel);
    const first = nodes[0];
    const last = nodes.at(-1);
    const active = document.activeElement;
    if (!first || !top.panel.contains(active) ||
      (event.shiftKey ? active === first : active === last || active === top.panel)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      if (!first) top.panel.focus({ preventScroll: true });
    }
  }
}

function onFocus(event: FocusEvent) {
  const top = layers.at(-1);
  if (!top) return;
  if (top.panel.contains(event.target as Node)) top.last = event.target as HTMLElement;
  else focus(top);
}

/** One stack owns focus, Escape and scroll locking across nested dialogs. */
export function attachModalLayer(
  panel: HTMLElement,
  overlay: HTMLElement,
  close: () => void,
  initialFocus: HTMLElement | null = null,
): () => void {
  const layer: ModalLayer = {
    panel, overlay, close,
    previous: document.activeElement as HTMLElement | null,
    last: null,
  };
  if (layers.length === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
  }
  overlay.style.zIndex = String(115 + sequence++ * 10);
  layers.push(layer);
  focus(layer, initialFocus);
  return () => {
    const wasTop = layers.at(-1) === layer;
    const index = layers.indexOf(layer);
    if (index < 0) return;
    layers.splice(index, 1);
    const top = layers.at(-1);
    if (!top) {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
      sequence = 0;
    }
    if (!wasTop) return;
    if (layer.previous && visible(layer.previous) && (!top || top.panel.contains(layer.previous))) {
      layer.previous.focus({ preventScroll: true });
    } else if (top) focus(top);
  };
}
