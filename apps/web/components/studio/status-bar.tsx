'use client';

/**
 * Status Bar —— 画布底部一行状态信息(像 Photoshop 底部那条)。
 *
 * 显示:
 *   - 当前工作区尺寸 / zoom
 *   - 选中信息(选了几张图层 / 总图层数)
 *   - 当前工具 + 提示
 *   - 历史记录摘要("X 步可撤销 · 最近:Y")
 *   - 网络状态(可选)
 */

import { useEffect, useState } from 'react';
import type { CanvasState } from '@/lib/studio/types';
import { summarize } from '@/lib/studio/history';
import type { HistoryState } from '@/lib/studio/history';

interface Props {
  canvas: CanvasState;
  history: HistoryState;
  /** 一句话状态(例如生成中文案) */
  message?: string;
}

const TOOL_HINTS: Record<string, string> = {
  move: '移动 / 选择',
  marquee: '矩形选区',
  lasso: '套索选区',
  brush: '蒙版笔刷',
  eraser: '橡皮',
  text: '文本',
  shape: '形状',
  pan: '抓手平移',
  eyedropper: '拾色',
};

export function StatusBar({ canvas, history, message }: Props) {
  const [now, setNow] = useState<string>(() => formatTime());
  useEffect(() => {
    const id = setInterval(() => setNow(formatTime()), 30_000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="h-7 border-t border-cream-400/60 bg-cream-100/80 backdrop-blur-md flex items-center px-3 gap-3 text-[11px] text-ink-500 shrink-0 select-none">
      <span className="tabular-nums">
        <span className="text-ink-400">画布</span> {canvas.workspace.w}×{canvas.workspace.h}
      </span>
      <span className="text-cream-500">·</span>
      <span className="tabular-nums">
        <span className="text-ink-400">缩放</span> {Math.round(canvas.viewport.zoom * 100)}%
      </span>
      <span className="text-cream-500">·</span>
      <span className="tabular-nums">
        <span className="text-ink-400">图层</span> {canvas.layers.length}
        {canvas.selection.layerIds.length > 0 && (
          <span className="text-claude-orange ml-1">({canvas.selection.layerIds.length} 选)</span>
        )}
      </span>
      <span className="text-cream-500">·</span>
      <span>
        <span className="text-ink-400">工具</span> {TOOL_HINTS[canvas.activeTool] ?? canvas.activeTool}
      </span>
      <span className="flex-1" />
      {message && (
        <span className="truncate text-claude-orange max-w-[40%]" title={message}>{message}</span>
      )}
      <span className="text-cream-500">·</span>
      <span className="truncate text-ink-400 max-w-[36%]" title={summarize(history)}>{summarize(history)}</span>
      <span className="text-cream-500">·</span>
      <span className="tabular-nums">{now}</span>
    </div>
  );
}

function formatTime(): string {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function pad2(n: number): string { return n < 10 ? `0${n}` : String(n); }
