'use client';

import { useEffect } from 'react';

/**
 * Detect whether the keyboard event originated from an editable element.
 * We want global shortcuts (Cmd+K, "?") to still work when focus is on a
 * non-text control like a button, but NOT to hijack typing in inputs.
 */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!t || !(t instanceof HTMLElement)) return false;
  const tag = t.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (t.isContentEditable) return true;
  return false;
}

export type ShortcutHandler = (e: KeyboardEvent) => void;

export interface ShortcutBinding {
  /** e.key value, lower-cased ('k', '?', 'escape', '/') */
  key: string;
  /** require Cmd (mac) or Ctrl (win/linux) */
  mod?: boolean;
  /** require shift */
  shift?: boolean;
  /** allow shortcut even when an editable element has focus */
  allowInEditable?: boolean;
  handler: ShortcutHandler;
}

/**
 * Global keyboard-shortcut registration. Pass a stable array (memo'd or
 * defined at module scope) for best results — re-binds on identity change.
 */
export function useShortcuts(bindings: ShortcutBinding[]): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const editable = isEditableTarget(e.target);
      const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
      const modPressed = isMac ? e.metaKey : e.ctrlKey;
      const key = (e.key || '').toLowerCase();
      for (const b of bindings) {
        if (key !== b.key.toLowerCase()) continue;
        if (b.mod && !modPressed) continue;
        if (!b.mod && (e.metaKey || e.ctrlKey)) continue;
        if (b.shift && !e.shiftKey) continue;
        if (!b.shift && e.shiftKey && b.key !== '?') continue;
        if (editable && !b.allowInEditable) continue;
        e.preventDefault();
        b.handler(e);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bindings]);
}

/** Pretty key label for the current platform. */
export function modKeyLabel(): string {
  if (typeof navigator === 'undefined') return 'Ctrl';
  return /Mac|iPod|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
}

/** Static shortcut catalogue used by both the cheatsheet modal and /help/shortcuts. */
export const SHORTCUT_CATALOG: ReadonlyArray<{
  group: string;
  items: ReadonlyArray<{ keys: string[]; descKey: string; desc: string; descEn: string }>;
}> = [
  {
    group: 'general',
    items: [
      { keys: ['mod', 'K'], descKey: 'openPalette', desc: '打开命令面板', descEn: 'Open command palette' },
      { keys: ['?'],        descKey: 'showHelp',    desc: '显示快捷键帮助', descEn: 'Show shortcut help' },
      { keys: ['Esc'],      descKey: 'close',       desc: '关闭弹层 / 取消', descEn: 'Close overlay / cancel' },
    ],
  },
  {
    group: 'navigation',
    items: [
      { keys: ['G', 'D'], descKey: 'goDashboard',  desc: '前往仪表盘',     descEn: 'Go to dashboard' },
      { keys: ['G', 'C'], descKey: 'goChat',       desc: '前往对话',       descEn: 'Go to chat' },
      { keys: ['G', 'W'], descKey: 'goWorkflows',  desc: '前往工作流',     descEn: 'Go to workflows' },
      { keys: ['G', 'S'], descKey: 'goSettings',   desc: '前往设置',       descEn: 'Go to settings' },
    ],
  },
];
