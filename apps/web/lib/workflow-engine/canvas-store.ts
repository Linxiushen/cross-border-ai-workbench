'use client';

/**
 * Canvas Store (v2) —— 工作流画布的单一事实来源（Zustand + immer-style 浅拷贝）。
 *
 * 设计动机:
 *   - 老的 EngineBuilder 把所有状态都塞到 React 组件 useState 里, 导致快捷键 hook、
 *     右侧检查器、调色板都要 props drilling 共享 ref / 闭包, 历史栈也散落在多个 useRef.
 *   - v2 把"画布状态 + 选区 + 历史 + dirty + 校验"集中到一个 store, 让 toolbar /
 *     palette / inspector / hooks 都能选择性订阅, 互不重渲染.
 *
 * 不持久化 —— store 在 Provider 卸载即销毁, 不写 localStorage（剪贴板单独走）.
 * 不与后端直接交互 —— Save / Run 由外层 builder-client 调用 workflowEngineApi.
 */

import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { WfValidationResult } from '@/lib/api-ext';

/** 后端约定:节点 / 边 / 定义 —— 与 components/workflow/engine-builder.tsx 中的同名类型保持一致 */
export interface CanvasNode {
  id: string;
  type: string;
  label?: string;
  params: Record<string, unknown>;
  retries?: number;
  retryBackoffSec?: number;
  continueOnError?: boolean;
  timeoutSec?: number;
  /** 自定义边框配色（覆盖分类色） */
  colorOverride?: string;
  /** sticky 类型专用 */
  stickyText?: string;
  /** UI 坐标 —— 不入后端定义, 由 store 内部维护 */
  position?: { x: number; y: number };
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  /** when 守卫表达式 */
  when?: string;
}

export interface CanvasDefinition {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  inputs?: Record<string, unknown>;
}

/** 历史栈一帧的快照 —— 仅捕获影响后端定义的字段 */
export interface CanvasSnapshot {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  inputs?: Record<string, unknown>;
}

export const HISTORY_LIMIT = 100;
export const HISTORY_COALESCE_MS = 400;

export interface CanvasState {
  // ─── 数据 ───
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  inputs: Record<string, unknown>;

  // ─── 选区 ───
  selectedNodeIds: string[];
  selectedEdgeId: string | null;

  // ─── 编辑态 ───
  readOnly: boolean;
  dirty: boolean;
  /** 校验报告（由外层节流后传入） */
  validation: WfValidationResult | null;
  /** 节点运行时状态（查看 run 时用） */
  runStatus: Record<string, string>;

  // ─── 历史 ───
  past: CanvasSnapshot[];
  future: CanvasSnapshot[];
  lastSnapshotAt: number;
  /** undo/redo 自身的 set 不应再入栈 */
  suppressHistory: boolean;

  // ─── Actions ───
  hydrate: (def: CanvasDefinition, opts?: { readOnly?: boolean }) => void;
  setReadOnly: (ro: boolean) => void;
  setValidation: (v: WfValidationResult | null) => void;
  setRunStatus: (s: Record<string, string>) => void;
  markClean: () => void;

  // 选区
  selectNode: (id: string | null, opts?: { additive?: boolean }) => void;
  selectEdge: (id: string | null) => void;
  clearSelection: () => void;
  selectAll: () => void;

  // 节点 / 边 CRUD
  addNode: (node: CanvasNode) => void;
  patchNode: (id: string, patch: Partial<CanvasNode>) => void;
  patchNodePosition: (id: string, position: { x: number; y: number }) => void;
  deleteNode: (id: string) => void;
  addEdge: (edge: CanvasEdge) => void;
  patchEdge: (id: string, patch: Partial<CanvasEdge>) => void;
  deleteEdge: (id: string) => void;

  // 批量
  deleteSelection: () => void;
  duplicateSelection: () => string[];

  // 历史
  pushHistory: () => void;
  undo: () => void;
  redo: () => void;

  // 派生
  toDefinition: () => CanvasDefinition;
}

/** 短 id —— 仅画布内唯一即可 */
export function shortId(prefix: string, taken: Set<string>): string {
  const clean = prefix.split('_')[0] || 'n';
  for (let i = 0; i < 30; i++) {
    const id = `${clean}_${Math.random().toString(36).slice(2, 6)}`;
    if (!taken.has(id)) return id;
  }
  return `${clean}_${Date.now().toString(36)}`;
}

function snap(state: CanvasState): CanvasSnapshot {
  return {
    nodes: state.nodes.map((n) => ({ ...n, params: { ...n.params } })),
    edges: state.edges.map((e) => ({ ...e })),
    inputs: { ...(state.inputs ?? {}) },
  };
}

function restore(snap: CanvasSnapshot): Partial<CanvasState> {
  return {
    nodes: snap.nodes.map((n) => ({ ...n, params: { ...n.params } })),
    edges: snap.edges.map((e) => ({ ...e })),
    inputs: { ...(snap.inputs ?? {}) },
  };
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  nodes: [],
  edges: [],
  inputs: {},
  selectedNodeIds: [],
  selectedEdgeId: null,
  readOnly: false,
  dirty: false,
  validation: null,
  runStatus: {},
  past: [],
  future: [],
  lastSnapshotAt: 0,
  suppressHistory: false,

  hydrate: (def, opts) => set(() => ({
    nodes: (def.nodes ?? []).map((n) => ({ ...n, params: { ...(n.params ?? {}) } })),
    edges: (def.edges ?? []).map((e, i) => ({ ...e, id: e.id ?? `e_${i}_${e.source}_${e.target}` })),
    inputs: { ...(def.inputs ?? {}) },
    selectedNodeIds: [],
    selectedEdgeId: null,
    readOnly: opts?.readOnly ?? false,
    dirty: false,
    past: [],
    future: [],
    lastSnapshotAt: 0,
  })),

  setReadOnly: (ro) => set({ readOnly: ro }),
  setValidation: (v) => set({ validation: v }),
  setRunStatus: (s) => set({ runStatus: s }),
  markClean: () => set({ dirty: false }),

  selectNode: (id, opts) => set((s) => {
    if (id === null) return { selectedNodeIds: [], selectedEdgeId: null };
    if (opts?.additive) {
      const has = s.selectedNodeIds.includes(id);
      return {
        selectedNodeIds: has ? s.selectedNodeIds.filter((x) => x !== id) : [...s.selectedNodeIds, id],
        selectedEdgeId: null,
      };
    }
    return { selectedNodeIds: [id], selectedEdgeId: null };
  }),

  selectEdge: (id) => set({ selectedEdgeId: id, selectedNodeIds: [] }),

  clearSelection: () => set({ selectedNodeIds: [], selectedEdgeId: null }),

  selectAll: () => set((s) => ({ selectedNodeIds: s.nodes.map((n) => n.id), selectedEdgeId: null })),

  addNode: (node) => {
    if (get().readOnly) return;
    get().pushHistory();
    set((s) => ({
      nodes: [...s.nodes, { ...node, params: { ...(node.params ?? {}) } }],
      selectedNodeIds: [node.id],
      selectedEdgeId: null,
      dirty: true,
    }));
  },

  patchNode: (id, patch) => {
    if (get().readOnly) return;
    // 位置变化与连续输入做合并(不每帧入栈)
    if (!get().suppressHistory) get().pushHistory();
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, ...patch, params: patch.params ?? n.params } : n)),
      dirty: true,
    }));
  },

  patchNodePosition: (id, position) => {
    // 位置不入历史(否则拖动会塞满栈), 但标 dirty
    set((s) => ({
      nodes: s.nodes.map((n) => (n.id === id ? { ...n, position } : n)),
      dirty: true,
    }));
  },

  deleteNode: (id) => {
    if (get().readOnly) return;
    get().pushHistory();
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      edges: s.edges.filter((e) => e.source !== id && e.target !== id),
      selectedNodeIds: s.selectedNodeIds.filter((x) => x !== id),
      selectedEdgeId: s.selectedEdgeId,
      dirty: true,
    }));
  },

  addEdge: (edge) => {
    if (get().readOnly) return;
    const exists = get().edges.some((e) => e.source === edge.source && e.target === edge.target);
    if (exists) return;
    if (edge.source === edge.target) return;
    get().pushHistory();
    set((s) => ({ edges: [...s.edges, edge], dirty: true }));
  },

  patchEdge: (id, patch) => {
    if (get().readOnly) return;
    if (!get().suppressHistory) get().pushHistory();
    set((s) => ({
      edges: s.edges.map((e) => (e.id === id ? { ...e, ...patch } : e)),
      dirty: true,
    }));
  },

  deleteEdge: (id) => {
    if (get().readOnly) return;
    get().pushHistory();
    set((s) => ({
      edges: s.edges.filter((e) => e.id !== id),
      selectedEdgeId: s.selectedEdgeId === id ? null : s.selectedEdgeId,
      dirty: true,
    }));
  },

  deleteSelection: () => {
    const { readOnly, selectedNodeIds, selectedEdgeId } = get();
    if (readOnly) return;
    if (selectedNodeIds.length === 0 && !selectedEdgeId) return;
    get().pushHistory();
    set((s) => {
      const killIds = new Set(selectedNodeIds);
      return {
        nodes: s.nodes.filter((n) => !killIds.has(n.id)),
        edges: s.edges.filter((e) => !killIds.has(e.source) && !killIds.has(e.target) && e.id !== selectedEdgeId),
        selectedNodeIds: [],
        selectedEdgeId: null,
        dirty: true,
      };
    });
  },

  duplicateSelection: () => {
    const s = get();
    if (s.readOnly || s.selectedNodeIds.length === 0) return [];
    s.pushHistory();
    const taken = new Set(s.nodes.map((n) => n.id));
    const idMap = new Map<string, string>();
    const picked = s.nodes.filter((n) => s.selectedNodeIds.includes(n.id));
    const cloned: CanvasNode[] = picked.map((n) => {
      const nid = shortId(n.type, taken);
      taken.add(nid);
      idMap.set(n.id, nid);
      return {
        ...n,
        id: nid,
        params: { ...(n.params ?? {}) },
        position: n.position ? { x: n.position.x + 32, y: n.position.y + 32 } : undefined,
      };
    });
    const internalEdges = s.edges
      .filter((e) => idMap.has(e.source) && idMap.has(e.target))
      .map((e) => ({
        ...e,
        id: `e_${Math.random().toString(36).slice(2, 8)}`,
        source: idMap.get(e.source)!,
        target: idMap.get(e.target)!,
      }));
    set((st) => ({
      nodes: [...st.nodes, ...cloned],
      edges: [...st.edges, ...internalEdges],
      selectedNodeIds: cloned.map((n) => n.id),
      selectedEdgeId: null,
      dirty: true,
    }));
    return cloned.map((n) => n.id);
  },

  pushHistory: () => {
    const s = get();
    if (s.suppressHistory) return;
    const now = Date.now();
    const newSnap = snap(s);
    // 合并 400ms 内的连续修改
    if (now - s.lastSnapshotAt < HISTORY_COALESCE_MS && s.past.length > 0) {
      const past = [...s.past];
      past[past.length - 1] = newSnap;
      set({ past, future: [], lastSnapshotAt: now });
      return;
    }
    const past = [...s.past, newSnap];
    if (past.length > HISTORY_LIMIT) past.shift();
    set({ past, future: [], lastSnapshotAt: now });
  },

  undo: () => {
    const s = get();
    if (s.past.length === 0) return;
    const past = [...s.past];
    const prev = past.pop()!;
    const future = [...s.future, snap(s)];
    set({
      ...restore(prev),
      past,
      future,
      suppressHistory: true,
      dirty: true,
      selectedNodeIds: [],
      selectedEdgeId: null,
    });
    queueMicrotask(() => set({ suppressHistory: false }));
  },

  redo: () => {
    const s = get();
    if (s.future.length === 0) return;
    const future = [...s.future];
    const next = future.pop()!;
    const past = [...s.past, snap(s)];
    set({
      ...restore(next),
      past,
      future,
      suppressHistory: true,
      dirty: true,
      selectedNodeIds: [],
      selectedEdgeId: null,
    });
    queueMicrotask(() => set({ suppressHistory: false }));
  },

  toDefinition: () => {
    const s = get();
    return {
      nodes: s.nodes.map((n) => {
        // 后端不需要 position 字段, 但留着方便回流
        const out: CanvasNode = { ...n, params: { ...n.params } };
        return out;
      }),
      edges: s.edges.map((e) => ({ ...e })),
      inputs: { ...(s.inputs ?? {}) },
    };
  },
}));

/** 节流选择器 —— 让 toolbar 只重渲一次, 而非随每个 node 变更 */
export function useCanvasSelector<T>(
  selector: (s: CanvasState) => T,
): T {
  return useCanvasStore(useShallow(selector));
}
