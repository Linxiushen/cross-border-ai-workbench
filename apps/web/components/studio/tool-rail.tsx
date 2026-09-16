'use client';

/**
 * Studio 工具栏(左侧垂直窄条) —— Photoshop / Figma 风格。
 *
 * 设计:
 *   - 单列、48px 宽,只放图标(hover 显示 tooltip + 快捷键提示)
 *   - 当前工具高亮(白底 + 橙色左缘条)
 *   - 顶部 4 个核心工具,中间分隔,底部 3 个辅助工具(pan / hand / picker)
 *   - 按 V/M/B/E/T/U/H/I 切换 —— 见 lib/studio/keyboard
 */

import { useState } from 'react';
import type { ToolName } from '@/lib/studio/types';
import { SHORTCUTS, formatCombo } from '@/lib/studio/keyboard';

interface ToolDef {
  id: ToolName;
  label: string;
  hint: string;
  shortcut: string;
  group: 'top' | 'bottom';
  icon: React.ReactNode;
}

const ICON_PROPS: React.SVGProps<SVGSVGElement> = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

const TOOLS: ToolDef[] = [
  { id: 'move', label: '移动 / 选择', hint: '选中图层并拖动', shortcut: SHORTCUTS.tool_move[0], group: 'top',
    icon: <svg {...ICON_PROPS}><path d="M5 3 L5 17 L9 13 L11 18 L13 17 L11 13 L17 13 Z" /></svg> },
  { id: 'marquee', label: '矩形选区', hint: '画选区做局部应用', shortcut: SHORTCUTS.tool_marquee[0], group: 'top',
    icon: <svg {...ICON_PROPS}><rect x="4" y="4" width="16" height="16" rx="0" strokeDasharray="3 2" /></svg> },
  { id: 'brush', label: '笔刷(蒙版)', hint: '在原图上画 inpaint 蒙版', shortcut: SHORTCUTS.tool_brush[0], group: 'top',
    icon: <svg {...ICON_PROPS}><path d="M4 20 L9 15 M9 15 L15 9 L19 13 L13 19 Z M15 9 L19 5" /></svg> },
  { id: 'eraser', label: '橡皮', hint: '擦掉笔刷蒙版', shortcut: SHORTCUTS.tool_eraser[0], group: 'top',
    icon: <svg {...ICON_PROPS}><path d="M3 17 L10 10 L17 17 L13 21 L3 17 Z M10 10 L17 3 L21 7 L17 17" /></svg> },
  { id: 'text', label: '文本', hint: '加水印 / 标题', shortcut: SHORTCUTS.tool_text[0], group: 'top',
    icon: <svg {...ICON_PROPS}><path d="M5 6 L19 6 M12 6 L12 19 M8 19 L16 19" /></svg> },
  { id: 'shape', label: '形状', hint: '矩形 / 椭圆 / 直线', shortcut: SHORTCUTS.tool_shape[0], group: 'top',
    icon: <svg {...ICON_PROPS}><rect x="3" y="3" width="11" height="11" /><circle cx="16" cy="16" r="5" /></svg> },
  // 分组分隔
  { id: 'pan', label: '抓手平移', hint: '空格临时切换', shortcut: SHORTCUTS.tool_pan[0], group: 'bottom',
    icon: <svg {...ICON_PROPS}><path d="M7 11 V6 a1 1 0 0 1 2 0 v5 M9 11 V4 a1 1 0 0 1 2 0 v7 M11 11 V5 a1 1 0 0 1 2 0 v6 M13 11 V7 a1 1 0 0 1 2 0 v9 a4 4 0 0 1 -8 0 V12" /></svg> },
  { id: 'eyedropper', label: '拾色器', hint: '从画布吸色', shortcut: SHORTCUTS.tool_eyedropper[0], group: 'bottom',
    icon: <svg {...ICON_PROPS}><path d="M3 21 L9 15 M9 15 L13 11 L11 9 L15 5 L19 9 L15 13 L13 11" /></svg> },
];

interface Props {
  active: ToolName;
  onSelect: (t: ToolName) => void;
}

export function ToolRail({ active, onSelect }: Props) {
  const top = TOOLS.filter((t) => t.group === 'top');
  const bottom = TOOLS.filter((t) => t.group === 'bottom');
  return (
    <aside className="w-12 shrink-0 border-r border-cream-400/60 bg-cream-100/80 backdrop-blur flex flex-col items-center py-2">
      {top.map((t) => (
        <ToolButton key={t.id} tool={t} active={active === t.id} onSelect={onSelect} />
      ))}
      <div className="w-6 h-px bg-cream-400 my-2" aria-hidden />
      {bottom.map((t) => (
        <ToolButton key={t.id} tool={t} active={active === t.id} onSelect={onSelect} />
      ))}
    </aside>
  );
}

function ToolButton({ tool, active, onSelect }: { tool: ToolDef; active: boolean; onSelect: (t: ToolName) => void }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      type="button"
      onClick={() => onSelect(tool.id)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      aria-label={tool.label}
      title={`${tool.label} (${formatCombo(tool.shortcut)})`}
      className={`relative w-10 h-10 rounded-lg flex items-center justify-center mb-0.5 transition-all duration-150
                  focus-visible:outline-none focus-visible:shadow-ringClaude ${
                    active
                      ? 'bg-white text-ink-900 shadow-soft border border-claude-300'
                      : 'text-ink-500 hover:text-ink-900 hover:bg-cream-200/60'
                  }`}
    >
      {active && (
        <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-claude-orange" />
      )}
      {tool.icon}
      {/* Tooltip 浮在右侧 */}
      {hover && (
        <div className="absolute left-full ml-2 top-1/2 -translate-y-1/2 z-50 pointer-events-none whitespace-nowrap rounded-md bg-ink-900 text-cream-50 text-[11px] px-2 py-1 shadow-lift inline-flex items-center gap-2">
          {tool.label}
          <kbd className="px-1.5 py-0.5 rounded bg-ink-700 text-cream-200 font-mono text-[10px]">
            {formatCombo(tool.shortcut)}
          </kbd>
        </div>
      )}
    </button>
  );
}
