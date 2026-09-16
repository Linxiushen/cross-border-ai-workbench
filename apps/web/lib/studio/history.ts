/**
 * 命令式 undo/redo 历史 —— 给 canvas-state reducer 配套使用。
 *
 * 设计要点:
 *   - 双栈结构(undo / redo);redo 在用户做新动作时清空
 *   - 命令携带 before/after patch,reducer apply(after) 前先 push(cmd)
 *   - 同 kind 连续命令(滑块、笔刷连画)会合并 → 一次 undo 撤掉一整段
 *   - 上限 N(默认 100)防内存爆
 *   - 可序列化(导出导入恢复整段操作记录)
 *
 * 不依赖 React,纯结构;reducer 调它就行。
 */

import type { Command, CommandKind } from './types';

export interface HistoryState {
  past: Command[];
  future: Command[];
  /** 上限 */
  limit: number;
}

export const HISTORY_DEFAULT_LIMIT = 100;

export function createHistory(limit = HISTORY_DEFAULT_LIMIT): HistoryState {
  return { past: [], future: [], limit };
}

/** 合并间隔:同 kind 连续命令时间相距 ≤ COALESCE_MS 才合并;否则当独立 */
export const COALESCE_MS = 400;

export function push(h: HistoryState, cmd: Command): HistoryState {
  // 新动作 → 丢掉 redo
  const future: Command[] = [];
  let past = [...h.past];
  const top = past[past.length - 1];
  // 合并:同 kind + 都标 coalescible + 时间窗内
  if (top && top.kind === cmd.kind && top.coalescible && cmd.coalescible && cmd.ts - top.ts < COALESCE_MS) {
    // 合并:保留 top.before,after 用最新一个的 after
    past[past.length - 1] = {
      ...top,
      after: cmd.after,
      ts: cmd.ts,
    };
  } else {
    past.push(cmd);
  }
  // 截断
  if (past.length > h.limit) past = past.slice(past.length - h.limit);
  return { ...h, past, future };
}

/** 弹出最近一条;调用方负责拿 cmd.before 去 apply */
export function undo(h: HistoryState): { next: HistoryState; cmd: Command | null } {
  if (h.past.length === 0) return { next: h, cmd: null };
  const past = h.past.slice(0, -1);
  const cmd = h.past[h.past.length - 1];
  const future = [cmd, ...h.future];
  return { next: { ...h, past, future }, cmd };
}

/** 反向 */
export function redo(h: HistoryState): { next: HistoryState; cmd: Command | null } {
  if (h.future.length === 0) return { next: h, cmd: null };
  const cmd = h.future[0];
  const future = h.future.slice(1);
  const past = [...h.past, cmd];
  return { next: { ...h, past, future }, cmd };
}

export function canUndo(h: HistoryState): boolean { return h.past.length > 0; }
export function canRedo(h: HistoryState): boolean { return h.future.length > 0; }

export function clear(h: HistoryState): HistoryState {
  return { ...h, past: [], future: [] };
}

/** 拿过去 N 条用于 UI(History 面板) */
export function recent(h: HistoryState, n = 50): Command[] {
  return h.past.slice(-n);
}

/** 给当前 history 一句话总结(给 UI 显示提示用) */
export function summarize(h: HistoryState): string {
  if (h.past.length === 0) return '空白画布';
  const last = h.past[h.past.length - 1];
  return `${h.past.length} 步可撤销 · 最近:${last.label}`;
}

/** Command 工厂(给 reducer 用,避免每次手撕字段) */
export function makeCommand(opts: {
  kind: CommandKind;
  before: any;
  after: any;
  label: string;
  coalescible?: boolean;
}): Command {
  return {
    kind: opts.kind,
    before: opts.before,
    after: opts.after,
    label: opts.label,
    coalescible: opts.coalescible ?? false,
    ts: Date.now(),
  };
}

/** 给定一系列原始命令,逐个 push 回放 */
export function replay(cmds: Command[], limit = HISTORY_DEFAULT_LIMIT): HistoryState {
  let h = createHistory(limit);
  for (const c of cmds) h = push(h, c);
  return h;
}

/**
 * 序列化整个历史(用于导出工作流到 JSON / 时间线分享)。
 * 注:我们只把 past 序列化;future 是 redo 栈,用户重新打开通常不需要保留 redo 栈。
 */
export function serialize(h: HistoryState): string {
  return JSON.stringify({ v: 1, past: h.past });
}
export function deserialize(json: string, limit = HISTORY_DEFAULT_LIMIT): HistoryState {
  try {
    const obj = JSON.parse(json);
    if (obj && Array.isArray(obj.past)) {
      return { past: obj.past, future: [], limit };
    }
  } catch {
    // 静默 fallback
  }
  return createHistory(limit);
}

// ─── 命令构造便利函数(reducer 友好) ──────────────────────────────
export const Cmd = {
  addLayer: (layer: any, atIndex: number) =>
    makeCommand({ kind: 'add_layer', before: { atIndex }, after: { layer, atIndex }, label: `添加图层「${layer.name}」` }),

  removeLayer: (layerId: string, layer: any, index: number) =>
    makeCommand({ kind: 'remove_layer', before: { layer, index }, after: { layerId }, label: `删除图层「${layer.name}」` }),

  updateLayer: (layerId: string, before: any, after: any, fieldHint = '属性') =>
    makeCommand({ kind: 'update_layer', before: { layerId, patch: before }, after: { layerId, patch: after }, label: `修改 ${fieldHint}`, coalescible: true }),

  reorderLayers: (beforeOrder: string[], afterOrder: string[]) =>
    makeCommand({ kind: 'reorder_layers', before: beforeOrder, after: afterOrder, label: '重排图层' }),

  setOpacity: (layerId: string, before: number, after: number) =>
    makeCommand({ kind: 'set_opacity', before: { layerId, v: before }, after: { layerId, v: after }, label: `不透明度 ${Math.round(after * 100)}%`, coalescible: true }),

  setBlend: (layerId: string, before: string, after: string) =>
    makeCommand({ kind: 'set_blend', before: { layerId, v: before }, after: { layerId, v: after }, label: `混合模式 → ${after}` }),

  setVisibility: (layerId: string, after: boolean) =>
    makeCommand({ kind: 'set_visibility', before: { layerId, v: !after }, after: { layerId, v: after }, label: after ? '显示图层' : '隐藏图层' }),

  setLocked: (layerId: string, after: boolean) =>
    makeCommand({ kind: 'set_locked', before: { layerId, v: !after }, after: { layerId, v: after }, label: after ? '锁定图层' : '解锁图层' }),

  rename: (layerId: string, before: string, after: string) =>
    makeCommand({ kind: 'rename', before: { layerId, v: before }, after: { layerId, v: after }, label: `重命名为「${after}」` }),

  select: (before: string[], after: string[]) =>
    makeCommand({ kind: 'select', before, after, label: '选中变化' }),

  transform: (layerId: string, before: any, after: any) =>
    makeCommand({ kind: 'transform', before: { layerId, t: before }, after: { layerId, t: after }, label: '变换图层', coalescible: true }),

  maskPaint: (layerId: string, before: string, after: string) =>
    makeCommand({ kind: 'mask_paint', before: { layerId, data: before }, after: { layerId, data: after }, label: '蒙版笔刷', coalescible: true }),

  maskClear: (layerId: string, before: string) =>
    makeCommand({ kind: 'mask_clear', before: { layerId, data: before }, after: { layerId, data: '' }, label: '清空蒙版' }),

  setViewport: (before: any, after: any) =>
    makeCommand({ kind: 'set_viewport', before, after, label: '调整视图', coalescible: true }),
};
