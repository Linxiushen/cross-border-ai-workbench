'use client';

/**
 * use-canvas-history —— 暴露 undo / redo 能力, 同时报告 past/future 长度供 toolbar 启停按钮.
 *
 * 历史栈本体住在 canvas-store, 这里只是个轻量包装, 方便组件订阅长度变化触发重渲.
 * 单独抽出方便 toolbar.tsx 和 keyboard hook 共用.
 */

import { useCallback } from 'react';
import { useCanvasStore } from '@/lib/workflow-engine/canvas-store';

export interface CanvasHistoryApi {
  canUndo: boolean;
  canRedo: boolean;
  pastCount: number;
  futureCount: number;
  undo: () => void;
  redo: () => void;
}

export function useCanvasHistory(): CanvasHistoryApi {
  const pastCount = useCanvasStore((s) => s.past.length);
  const futureCount = useCanvasStore((s) => s.future.length);
  const undoFn = useCanvasStore((s) => s.undo);
  const redoFn = useCanvasStore((s) => s.redo);

  const undo = useCallback(() => undoFn(), [undoFn]);
  const redo = useCallback(() => redoFn(), [redoFn]);

  return {
    canUndo: pastCount > 0,
    canRedo: futureCount > 0,
    pastCount,
    futureCount,
    undo,
    redo,
  };
}
