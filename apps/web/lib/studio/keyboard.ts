/**
 * 键盘快捷键系统 —— Photoshop / Figma 风格的键位约定 + 注册器。
 *
 * 设计:
 *   - 跨平台:在 Mac 上 Cmd,在 Windows/Linux 上 Ctrl,都统一成 "mod" 修饰键
 *   - 描述符语法:"mod+z" "shift+space" "v" "[" 等等
 *   - 钩子返回反注册函数 → useEffect 一行就清理
 *   - 输入框聚焦时自动忽略快捷键(input/textarea/contenteditable)
 */

import { useEffect } from 'react';

export type KbHandler = (e: KeyboardEvent) => void | boolean;

/** 平台检测(SSR-safe) */
export function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/** 把 KeyboardEvent 归一化成 "mod+shift+k" 这种字符串 */
export function normalize(e: KeyboardEvent): string {
  const parts: string[] = [];
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  if (mod) parts.push('mod');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  // 主键
  let key = e.key;
  // 一些特殊键归一化
  if (key === ' ') key = 'space';
  if (key === 'Escape') key = 'esc';
  if (key === 'Enter') key = 'enter';
  if (key === 'ArrowUp') key = 'up';
  if (key === 'ArrowDown') key = 'down';
  if (key === 'ArrowLeft') key = 'left';
  if (key === 'ArrowRight') key = 'right';
  if (key === 'Tab') key = 'tab';
  if (key === 'Backspace') key = 'backspace';
  if (key === 'Delete') key = 'delete';
  if (key.length === 1) key = key.toLowerCase();
  // 不重复修饰键自己
  if (!['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) parts.push(key);
  return parts.join('+');
}

/** 是否当前焦点在文本输入控件,要避开 */
export function inEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target as Element).tagName) return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

// ─── 工业标准快捷键 ─────────────────────────────────────────
/** Photoshop / Figma 公共约定(可在 UI 提示框里展示) */
export const SHORTCUTS = {
  // 工具切换
  tool_move:     ['v'],
  tool_marquee:  ['m'],
  tool_lasso:    ['l'],
  tool_brush:    ['b'],
  tool_eraser:   ['e'],
  tool_text:     ['t'],
  tool_shape:    ['u'],
  tool_pan:      ['h', 'space'],     // space 临时切 pan
  tool_eyedropper: ['i'],
  // 编辑
  undo:          ['mod+z'],
  redo:          ['mod+shift+z', 'mod+y'],
  delete:        ['delete', 'backspace'],
  duplicate:     ['mod+d'],
  // 选择
  select_all:    ['mod+a'],
  deselect:      ['mod+shift+a', 'esc'],
  // 视图
  zoom_in:       ['mod+=', 'mod++'],
  zoom_out:      ['mod+-'],
  zoom_100:      ['mod+0'],
  fit_screen:    ['mod+1'],
  // 文件
  save:          ['mod+s'],
  // 笔刷大小
  brush_smaller: ['['],
  brush_larger:  [']'],
  // 图层
  layer_up:      ['mod+]'],
  layer_down:    ['mod+['],
  layer_top:     ['mod+shift+]'],
  layer_bottom:  ['mod+shift+['],
  toggle_visible: ['mod+,'],
  toggle_lock:   ['mod+/'],
  // 工作流
  generate:      ['mod+enter'],
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;

/** 全部组合查表:combo → action id */
export const COMBO_TO_ACTION = (() => {
  const m = new Map<string, ShortcutId>();
  for (const [id, combos] of Object.entries(SHORTCUTS)) {
    for (const c of combos as readonly string[]) m.set(c, id as ShortcutId);
  }
  return m;
})();

/** 给 UI 显示(↘ ⌘Z 这种)友好格式化 */
export function formatCombo(combo: string): string {
  const mac = isMac();
  return combo
    .split('+')
    .map((p) => {
      if (p === 'mod') return mac ? '⌘' : 'Ctrl';
      if (p === 'shift') return mac ? '⇧' : 'Shift';
      if (p === 'alt') return mac ? '⌥' : 'Alt';
      if (p === 'space') return '␣';
      if (p === 'enter') return '↵';
      if (p === 'esc') return 'Esc';
      if (p === 'up') return '↑';
      if (p === 'down') return '↓';
      if (p === 'left') return '←';
      if (p === 'right') return '→';
      if (p === 'tab') return '⇥';
      if (p === 'backspace') return '⌫';
      if (p === 'delete') return '⌦';
      if (p.length === 1) return p.toUpperCase();
      return p;
    })
    .join(mac ? '' : '+');
}

/** 给一个 action 拿第一条快捷键的友好显示 */
export function shortcutLabel(id: ShortcutId): string {
  const combos = SHORTCUTS[id];
  return formatCombo(combos[0]);
}

// ─── React hook ────────────────────────────────────────────
/**
 * 注册一组快捷键。
 * `handlers` 键是 action id,值是处理函数 → 命中时调用并自动 preventDefault。
 * 第二参 `options.ignoreInEditable=true`(默认)防止在 input 里抢 Cmd+A 等。
 */
export function useShortcuts(
  handlers: Partial<Record<ShortcutId, () => void>>,
  options: { ignoreInEditable?: boolean; capture?: boolean } = {},
) {
  const ignoreInEditable = options.ignoreInEditable ?? true;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (ignoreInEditable && inEditableElement(e.target)) return;
      const combo = normalize(e);
      const id = COMBO_TO_ACTION.get(combo);
      if (!id) return;
      const fn = handlers[id];
      if (!fn) return;
      e.preventDefault();
      fn();
    }
    window.addEventListener('keydown', onKey, { capture: options.capture });
    return () => window.removeEventListener('keydown', onKey, { capture: options.capture });
  }, [handlers, ignoreInEditable, options.capture]);
}

/** 只听一个 combo 的简化 hook */
export function useShortcut(combo: string, fn: () => void, deps: any[] = []) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (inEditableElement(e.target)) return;
      if (normalize(e) === combo) {
        e.preventDefault();
        fn();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Space + drag 模式:按下 space 暂时切到 pan,松开恢复 */
export function useTransientToolKey(
  key: string,
  onPress: () => void,
  onRelease: () => void,
): void {
  useEffect(() => {
    let pressed = false;
    function down(e: KeyboardEvent) {
      if (inEditableElement(e.target)) return;
      if (e.key === ' ' || e.code === 'Space' || e.key === key) {
        if (!pressed) {
          pressed = true;
          onPress();
        }
        e.preventDefault();
      }
    }
    function up(e: KeyboardEvent) {
      if (e.key === ' ' || e.code === 'Space' || e.key === key) {
        if (pressed) {
          pressed = false;
          onRelease();
        }
      }
    }
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [key, onPress, onRelease]);
}
