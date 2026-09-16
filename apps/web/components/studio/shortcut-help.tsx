'use client';

/**
 * Shortcut Help —— 按 ? / shift+/ 弹出的快捷键速查面板。
 *
 * 列表来自 lib/studio/keyboard 的 SHORTCUTS 表,按分类分组。
 * 用键盘可关闭(Esc),点遮罩也关。
 */

import { useState, useEffect } from 'react';
import { SHORTCUTS, formatCombo, type ShortcutId, normalize, inEditableElement } from '@/lib/studio/keyboard';

interface Section {
  title: string;
  items: Array<{ id: ShortcutId; label: string }>;
}

const SECTIONS: Section[] = [
  {
    title: '工具',
    items: [
      { id: 'tool_move',       label: '移动 / 选择' },
      { id: 'tool_marquee',    label: '矩形选区' },
      { id: 'tool_lasso',      label: '套索选区' },
      { id: 'tool_brush',      label: '笔刷(蒙版)' },
      { id: 'tool_eraser',     label: '橡皮' },
      { id: 'tool_text',       label: '文本' },
      { id: 'tool_shape',      label: '形状' },
      { id: 'tool_pan',        label: '抓手平移(空格临时)' },
      { id: 'tool_eyedropper', label: '拾色器' },
    ],
  },
  {
    title: '编辑',
    items: [
      { id: 'undo',      label: '撤销' },
      { id: 'redo',      label: '重做' },
      { id: 'delete',    label: '删除' },
      { id: 'duplicate', label: '复制' },
    ],
  },
  {
    title: '选择',
    items: [
      { id: 'select_all', label: '全选' },
      { id: 'deselect',   label: '取消选择' },
    ],
  },
  {
    title: '视图',
    items: [
      { id: 'zoom_in',     label: '放大' },
      { id: 'zoom_out',    label: '缩小' },
      { id: 'zoom_100',    label: '100%' },
      { id: 'fit_screen',  label: '适应屏幕' },
    ],
  },
  {
    title: '笔刷',
    items: [
      { id: 'brush_smaller', label: '笔刷变小' },
      { id: 'brush_larger',  label: '笔刷变大' },
    ],
  },
  {
    title: '图层',
    items: [
      { id: 'layer_up',        label: '上移图层' },
      { id: 'layer_down',      label: '下移图层' },
      { id: 'layer_top',       label: '移到顶层' },
      { id: 'layer_bottom',    label: '移到底层' },
      { id: 'toggle_visible',  label: '切换可见' },
      { id: 'toggle_lock',     label: '切换锁定' },
    ],
  },
  {
    title: '工作流',
    items: [
      { id: 'generate', label: '触发生成' },
      { id: 'save',     label: '保存' },
    ],
  },
];

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ShortcutHelp({ open, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="键盘快捷键"
      onClick={onClose}
      className="fixed inset-0 z-[200] bg-ink-900/40 backdrop-blur-sm flex items-center justify-center p-6 animate-fade-up"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-cream-50 border border-cream-400 rounded-2xl shadow-lift w-full max-w-3xl max-h-[80vh] overflow-hidden flex flex-col"
      >
        <header className="px-6 py-4 border-b border-cream-400 flex items-start justify-between">
          <div>
            <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 inline-flex items-center gap-2">
              <span className="w-1 h-1 bg-claude-orange rounded-full" />
              Shortcuts · 快捷键
            </div>
            <h2 className="font-serif text-2xl text-ink-900 mt-1">
              快捷键速查<span className="text-claude-orange">.</span>
            </h2>
            <div className="text-xs text-ink-500 mt-1">Photoshop / Figma 风格映射,可在画布任意位置按 <kbd className="px-1.5 py-0.5 rounded bg-cream-200 border border-cream-400 text-[10px] font-mono">?</kbd> 唤起</div>
          </div>
          <button
            onClick={onClose}
            className="p-2 -m-2 text-ink-400 hover:text-ink-700 text-lg leading-none transition-colors"
            aria-label="关闭"
          >✕</button>
        </header>

        <div className="overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-6">
          {SECTIONS.map((s) => (
            <div key={s.title}>
              <div className="text-[11px] uppercase tracking-eyebrow text-claude-orange font-medium mb-2">{s.title}</div>
              <ul className="space-y-1.5">
                {s.items.map((it) => (
                  <li key={it.id} className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-ink-700">{it.label}</span>
                    <span className="inline-flex items-center gap-1">
                      {SHORTCUTS[it.id].map((c, i) => (
                        <kbd key={i} className="px-1.5 py-0.5 rounded bg-white border border-cream-400 text-ink-700 font-mono text-[10px]">
                          {formatCombo(c)}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <footer className="px-6 py-3 border-t border-cream-400 text-[10px] text-ink-400 flex items-center justify-between">
          <span>按 <kbd className="px-1.5 py-0.5 rounded bg-cream-200 border border-cream-400 text-[10px] font-mono">Esc</kbd> 关闭</span>
          <span className="font-mono">Studio v0.1</span>
        </footer>
      </div>
    </div>
  );
}

/** 全局监听 ? 键弹出快捷键面板的 hook(给 Studio 页用) */
export function useShortcutHelpToggle(setOpen: (v: boolean) => void) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (inEditableElement(e.target)) return;
      const combo = normalize(e);
      if (combo === 'shift+?' || combo === '?') {
        e.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);
}
