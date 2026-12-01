/**
 * 画布全局状态机 —— useReducer 友好的 reducer + 一组合上层 action creators。
 *
 * 设计:
 *   - 状态 immutable;每次都返回新对象,React 引用比较友好
 *   - reducer 内部不发副作用(图像加载 / 异步在外面调用方处理)
 *   - 每个修改命令都同时 push 到 history 栈(便于 undo/redo)
 *   - 历史栈作为状态的一部分(暴露给 UI 显示)
 *
 * 用法:
 *   const [state, dispatch] = useReducer(canvasReducer, initialCanvasState());
 *   dispatch({ type: 'add_layer', layer });
 *   dispatch({ type: 'undo' });
 */

import type {
  CanvasState,
  Layer,
  Viewport,
  ToolName,
  Selection,
  BlendMode,
  Size,
  Vec2,
} from './types';
import { createEmptyState } from './types';
import type { HistoryState } from './history';
import { createHistory, push as historyPush, undo as historyUndo, redo as historyRedo, Cmd } from './history';

// ─── 总体状态 ───────────────────────────────────────────────
export interface StudioState {
  canvas: CanvasState;
  history: HistoryState;
}

export function initialStudioState(workspace?: Size): StudioState {
  return {
    canvas: createEmptyState(workspace),
    history: createHistory(),
  };
}

// ─── Action union ────────────────────────────────────────────
export type StudioAction =
  | { type: 'reset'; workspace?: Size }
  | { type: 'add_layer'; layer: Layer; atIndex?: number }
  | { type: 'remove_layer'; layerId: string }
  | { type: 'update_layer'; layerId: string; patch: Partial<Layer> }
  | { type: 'reorder_layers'; nextOrder: string[] }
  | { type: 'set_opacity'; layerId: string; opacity: number; coalesce?: boolean }
  | { type: 'set_blend'; layerId: string; blendMode: BlendMode }
  | { type: 'set_visibility'; layerId: string; visible: boolean }
  | { type: 'set_locked'; layerId: string; locked: boolean }
  | { type: 'rename'; layerId: string; name: string }
  | { type: 'select'; layerIds: string[] }
  | { type: 'select_one'; layerId: string; additive?: boolean }
  | { type: 'select_all' }
  | { type: 'clear_selection' }
  | { type: 'set_marquee'; marquee: Selection['marquee'] }
  | { type: 'set_viewport'; viewport: Viewport; coalesce?: boolean }
  | { type: 'set_tool'; tool: ToolName }
  | { type: 'set_tool_config'; patch: Partial<CanvasState['toolConfig']> }
  | { type: 'set_background'; color: string }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'replace'; canvas: CanvasState }; // 整图替换(用于 load 工程)

// ─── Reducer ─────────────────────────────────────────────────
export function studioReducer(state: StudioState, action: StudioAction): StudioState {
  switch (action.type) {
    case 'reset':
      return initialStudioState(action.workspace ?? state.canvas.workspace);

    case 'add_layer': {
      const layers = [...state.canvas.layers];
      const atIndex = action.atIndex ?? layers.length;
      layers.splice(atIndex, 0, action.layer);
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.addLayer(action.layer, atIndex));
      return { canvas, history };
    }

    case 'remove_layer': {
      const idx = state.canvas.layers.findIndex((l) => l.id === action.layerId);
      if (idx < 0) return state;
      const removed = state.canvas.layers[idx];
      const layers = state.canvas.layers.filter((l) => l.id !== action.layerId);
      const selection = {
        ...state.canvas.selection,
        layerIds: state.canvas.selection.layerIds.filter((id) => id !== action.layerId),
      };
      const canvas = { ...state.canvas, layers, selection };
      const history = historyPush(state.history, Cmd.removeLayer(action.layerId, removed, idx));
      return { canvas, history };
    }

    case 'update_layer': {
      const before = state.canvas.layers.find((l) => l.id === action.layerId);
      if (!before) return state;
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? ({ ...l, ...action.patch } as Layer) : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(
        state.history,
        Cmd.updateLayer(action.layerId, picked(before, action.patch), action.patch),
      );
      return { canvas, history };
    }

    case 'reorder_layers': {
      const byId = new Map(state.canvas.layers.map((l) => [l.id, l]));
      const reordered: Layer[] = action.nextOrder.map((id) => byId.get(id)!).filter(Boolean);
      // 把没在 nextOrder 里的图层(罕见,防丢)接在后面
      for (const l of state.canvas.layers) if (!action.nextOrder.includes(l.id)) reordered.push(l);
      const beforeOrder = state.canvas.layers.map((l) => l.id);
      const canvas = { ...state.canvas, layers: reordered };
      const history = historyPush(state.history, Cmd.reorderLayers(beforeOrder, action.nextOrder));
      return { canvas, history };
    }

    case 'set_opacity': {
      const before = state.canvas.layers.find((l) => l.id === action.layerId);
      if (!before) return state;
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? { ...l, opacity: clamp01(action.opacity) } : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.setOpacity(action.layerId, before.opacity, action.opacity));
      return { canvas, history };
    }

    case 'set_blend': {
      const before = state.canvas.layers.find((l) => l.id === action.layerId);
      if (!before) return state;
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? { ...l, blendMode: action.blendMode } : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.setBlend(action.layerId, before.blendMode, action.blendMode));
      return { canvas, history };
    }

    case 'set_visibility': {
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? { ...l, visible: action.visible } : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.setVisibility(action.layerId, action.visible));
      return { canvas, history };
    }

    case 'set_locked': {
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? { ...l, locked: action.locked } : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.setLocked(action.layerId, action.locked));
      return { canvas, history };
    }

    case 'rename': {
      const before = state.canvas.layers.find((l) => l.id === action.layerId);
      if (!before) return state;
      const layers = state.canvas.layers.map((l) =>
        l.id === action.layerId ? { ...l, name: action.name } : l,
      );
      const canvas = { ...state.canvas, layers };
      const history = historyPush(state.history, Cmd.rename(action.layerId, before.name, action.name));
      return { canvas, history };
    }

    case 'select': {
      const canvas = { ...state.canvas, selection: { ...state.canvas.selection, layerIds: action.layerIds } };
      return { ...state, canvas };
    }

    case 'select_one': {
      const cur = state.canvas.selection.layerIds;
      let next: string[];
      if (action.additive) {
        next = cur.includes(action.layerId) ? cur.filter((id) => id !== action.layerId) : [...cur, action.layerId];
      } else {
        next = [action.layerId];
      }
      const canvas = { ...state.canvas, selection: { ...state.canvas.selection, layerIds: next } };
      return { ...state, canvas };
    }

    case 'select_all': {
      const canvas = {
        ...state.canvas,
        selection: { ...state.canvas.selection, layerIds: state.canvas.layers.map((l) => l.id) },
      };
      return { ...state, canvas };
    }

    case 'clear_selection': {
      const canvas = { ...state.canvas, selection: { layerIds: [] } };
      return { ...state, canvas };
    }

    case 'set_marquee': {
      const canvas = { ...state.canvas, selection: { ...state.canvas.selection, marquee: action.marquee } };
      return { ...state, canvas };
    }

    case 'set_viewport': {
      const canvas = { ...state.canvas, viewport: action.viewport };
      // 视图变化不进入 undo 栈 —— 用户不希望按 Cmd+Z 把缩放也撤掉
      return { ...state, canvas };
    }

    case 'set_tool':
      return { ...state, canvas: { ...state.canvas, activeTool: action.tool } };

    case 'set_tool_config':
      return {
        ...state,
        canvas: { ...state.canvas, toolConfig: { ...state.canvas.toolConfig, ...action.patch } },
      };

    case 'set_background':
      return { ...state, canvas: { ...state.canvas, background: action.color } };

    case 'undo': {
      const { next, cmd } = historyUndo(state.history);
      if (!cmd) return state;
      const canvas = applyReverse(state.canvas, cmd);
      return { canvas, history: next };
    }

    case 'redo': {
      const { next, cmd } = historyRedo(state.history);
      if (!cmd) return state;
      const canvas = applyForward(state.canvas, cmd);
      return { canvas, history: next };
    }

    case 'replace':
      return { ...state, canvas: action.canvas };

    default: {
      // exhaustive
      const _exhaustive: never = action;
      void _exhaustive;
      return state;
    }
  }
}

// ─── 内部 helper ─────────────────────────────────────────────
function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** 从 before 里挑出 patch 里出现的 key,组成"反向 patch"(给 undo 用) */
function picked(before: Layer, patch: Partial<Layer>): Partial<Layer> {
  const out: any = {};
  for (const k of Object.keys(patch)) {
    out[k] = (before as any)[k];
  }
  return out;
}

/** 把 Command 正向应用(redo 用) */
function applyForward(canvas: CanvasState, cmd: any): CanvasState {
  switch (cmd.kind) {
    case 'add_layer':
      return insertLayer(canvas, cmd.after.layer, cmd.after.atIndex);
    case 'remove_layer':
      return removeLayer(canvas, cmd.after.layerId);
    case 'update_layer':
      return patchLayer(canvas, cmd.after.layerId, cmd.after.patch);
    case 'reorder_layers':
      return reorderLayers(canvas, cmd.after);
    case 'set_opacity':
      return patchLayer(canvas, cmd.after.layerId, { opacity: cmd.after.v });
    case 'set_blend':
      return patchLayer(canvas, cmd.after.layerId, { blendMode: cmd.after.v });
    case 'set_visibility':
      return patchLayer(canvas, cmd.after.layerId, { visible: cmd.after.v });
    case 'set_locked':
      return patchLayer(canvas, cmd.after.layerId, { locked: cmd.after.v });
    case 'rename':
      return patchLayer(canvas, cmd.after.layerId, { name: cmd.after.v });
    case 'select':
      return { ...canvas, selection: { ...canvas.selection, layerIds: cmd.after } };
    case 'transform':
      return patchLayer(canvas, cmd.after.layerId, { transform: cmd.after.t });
    default:
      return canvas;
  }
}

/** 把 Command 反向应用(undo 用) */
function applyReverse(canvas: CanvasState, cmd: any): CanvasState {
  switch (cmd.kind) {
    case 'add_layer':
      // 撤销添加 = 删除
      return removeLayer(canvas, cmd.after.layer.id);
    case 'remove_layer':
      // 撤销删除 = 插回原 index
      return insertLayer(canvas, cmd.before.layer, cmd.before.index);
    case 'update_layer':
      return patchLayer(canvas, cmd.before.layerId, cmd.before.patch);
    case 'reorder_layers':
      return reorderLayers(canvas, cmd.before);
    case 'set_opacity':
      return patchLayer(canvas, cmd.before.layerId, { opacity: cmd.before.v });
    case 'set_blend':
      return patchLayer(canvas, cmd.before.layerId, { blendMode: cmd.before.v });
    case 'set_visibility':
      return patchLayer(canvas, cmd.before.layerId, { visible: cmd.before.v });
    case 'set_locked':
      return patchLayer(canvas, cmd.before.layerId, { locked: cmd.before.v });
    case 'rename':
      return patchLayer(canvas, cmd.before.layerId, { name: cmd.before.v });
    case 'select':
      return { ...canvas, selection: { ...canvas.selection, layerIds: cmd.before } };
    case 'transform':
      return patchLayer(canvas, cmd.before.layerId, { transform: cmd.before.t });
    default:
      return canvas;
  }
}

function insertLayer(canvas: CanvasState, layer: Layer, index: number): CanvasState {
  const layers = [...canvas.layers];
  layers.splice(Math.max(0, Math.min(layers.length, index)), 0, layer);
  return { ...canvas, layers };
}
function removeLayer(canvas: CanvasState, layerId: string): CanvasState {
  return {
    ...canvas,
    layers: canvas.layers.filter((l) => l.id !== layerId),
    selection: { ...canvas.selection, layerIds: canvas.selection.layerIds.filter((id) => id !== layerId) },
  };
}
function patchLayer(canvas: CanvasState, layerId: string, patch: Partial<Layer>): CanvasState {
  return {
    ...canvas,
    layers: canvas.layers.map((l) => (l.id === layerId ? ({ ...l, ...patch } as Layer) : l)),
  };
}
function reorderLayers(canvas: CanvasState, order: string[]): CanvasState {
  const byId = new Map(canvas.layers.map((l) => [l.id, l]));
  const reordered: Layer[] = order.map((id) => byId.get(id)!).filter(Boolean);
  for (const l of canvas.layers) if (!order.includes(l.id)) reordered.push(l);
  return { ...canvas, layers: reordered };
}

// ─── selector / pure query helpers ──────────────────────────
export function selectedLayers(s: StudioState): Layer[] {
  const ids = new Set(s.canvas.selection.layerIds);
  return s.canvas.layers.filter((l) => ids.has(l.id));
}

export function findLayer(s: StudioState, id: string): Layer | undefined {
  return s.canvas.layers.find((l) => l.id === id);
}

export function layerCount(s: StudioState): number {
  return s.canvas.layers.length;
}

export function visibleLayers(s: StudioState): Layer[] {
  return s.canvas.layers.filter((l) => l.visible);
}

export function isLayerSelected(s: StudioState, id: string): boolean {
  return s.canvas.selection.layerIds.includes(id);
}

// ─── 高层 action 工厂(给 UI 简洁用) ────────────────────────────
export function createImageLayer(opts: {
  src: string;
  mimeType: string;
  natural: Size;
  name?: string;
  generated?: boolean;
  jobId?: string;
  position?: Vec2;
}): Layer {
  const w = opts.natural.w;
  const h = opts.natural.h;
  return {
    id: `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'image',
    name: opts.name ?? (opts.generated ? '生成结果' : '图像'),
    opacity: 1,
    visible: true,
    locked: false,
    blendMode: 'normal',
    bounds: { x: opts.position?.x ?? 0, y: opts.position?.y ?? 0, w, h },
    transform: { rotate: 0, scaleX: 1, scaleY: 1, anchor: { x: 0.5, y: 0.5 } },
    parentId: null,
    createdAt: Date.now(),
    src: opts.src,
    mimeType: opts.mimeType,
    natural: opts.natural,
    generated: opts.generated,
    jobId: opts.jobId,
  };
}

export function createTextLayer(text: string, position: Vec2 = { x: 0, y: 0 }): Layer {
  return {
    id: `txt_${Date.now().toString(36)}`,
    kind: 'text',
    name: text.slice(0, 14),
    opacity: 1,
    visible: true,
    locked: false,
    blendMode: 'normal',
    bounds: { x: position.x, y: position.y, w: 200, h: 40 },
    transform: { rotate: 0, scaleX: 1, scaleY: 1, anchor: { x: 0.5, y: 0.5 } },
    parentId: null,
    createdAt: Date.now(),
    text,
    fontFamily: 'Source Serif Pro',
    fontSize: 32,
    fontWeight: 400,
    color: '#1F1E1D',
    align: 'left',
    letterSpacing: 0,
    lineHeight: 1.2,
  };
}

export function createShapeLayer(shape: 'rect' | 'ellipse' | 'line', bounds = { x: 0, y: 0, w: 200, h: 200 }): Layer {
  return {
    id: `shp_${Date.now().toString(36)}`,
    kind: 'shape',
    name: shape === 'rect' ? '矩形' : shape === 'ellipse' ? '椭圆' : '直线',
    opacity: 1,
    visible: true,
    locked: false,
    blendMode: 'normal',
    bounds,
    transform: { rotate: 0, scaleX: 1, scaleY: 1, anchor: { x: 0.5, y: 0.5 } },
    parentId: null,
    createdAt: Date.now(),
    shape,
    fill: '#0F8F6F',
    stroke: null,
    strokeWidth: 0,
  };
}
