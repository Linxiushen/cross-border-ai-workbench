'use client';

/**
 * use-canvas-keyboard —— 绑定画布区域的全套快捷键:
 *   - Ctrl/Cmd + Z       撤销
 *   - Ctrl/Cmd + Shift+Z 重做  (也支持 Ctrl/Cmd+Y)
 *   - Ctrl/Cmd + C       复制选区
 *   - Ctrl/Cmd + V       从剪贴板粘贴
 *   - Ctrl/Cmd + D       复制并粘贴(原地)
 *   - Ctrl/Cmd + A       全选
 *   - Ctrl/Cmd + S       保存(onSave 回调)
 *   - Delete / Backspace 删除选区
 *   - Escape             清空选区
 *
 * 同步检测焦点是否在 input/textarea, 若在则透传按键(让用户能输入).
 */

import { useCallback, useEffect } from 'react';
import { useCanvasStore, shortId, type CanvasNode, type CanvasEdge } from '@/lib/workflow-engine/canvas-store';
import { toast } from '@/components/ui/toast';

const CLIPBOARD_KEY = 'neptune:engine-clipboard-v2';

interface ClipboardPayload {
  version: 2;
  nodes: Array<{ id: string; def: CanvasNode }>;
  edges: Array<{ source: string; target: string; when?: string }>;
}

function isEditableTarget(t: EventTarget | null): boolean {
  if (!t || !(t instanceof HTMLElement)) return false;
  const tag = t.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (t.isContentEditable) return true;
  return false;
}

export interface CanvasKeyboardOpts {
  /** Ctrl/Cmd+S → 保存; 由外层注入 */
  onSave?: () => void;
  /** 启用键盘绑定; readOnly 时一般传 false */
  enabled?: boolean;
}

export function useCanvasKeyboard(opts: CanvasKeyboardOpts = {}): void {
  const { onSave, enabled = true } = opts;

  const copySelection = useCallback(() => {
    const s = useCanvasStore.getState();
    if (s.selectedNodeIds.length === 0) return;
    const picked = s.nodes.filter((n) => s.selectedNodeIds.includes(n.id));
    const internalEdges = s.edges
      .filter((e) => s.selectedNodeIds.includes(e.source) && s.selectedNodeIds.includes(e.target))
      .map((e) => ({ source: e.source, target: e.target, when: e.when }));
    const payload: ClipboardPayload = {
      version: 2,
      nodes: picked.map((n) => ({ id: n.id, def: n })),
      edges: internalEdges,
    };
    try { localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(payload)); } catch { /* private mode */ }
    toast.info(`已复制 ${picked.length} 个节点`);
  }, []);

  const pasteFromClipboard = useCallback(() => {
    const s = useCanvasStore.getState();
    if (s.readOnly) return;
    let payload: ClipboardPayload | null = null;
    try {
      const raw = localStorage.getItem(CLIPBOARD_KEY);
      if (raw) payload = JSON.parse(raw);
    } catch { /* ignore */ }
    if (!payload || !Array.isArray(payload.nodes) || payload.nodes.length === 0) return;
    s.pushHistory();
    const taken = new Set(s.nodes.map((n) => n.id));
    const idMap = new Map<string, string>();
    const newNodes: CanvasNode[] = payload.nodes.map((p) => {
      const nid = shortId(p.def.type, taken);
      taken.add(nid);
      idMap.set(p.id, nid);
      return {
        ...p.def,
        id: nid,
        params: { ...(p.def.params ?? {}) },
        position: p.def.position
          ? { x: p.def.position.x + 32, y: p.def.position.y + 32 }
          : undefined,
      };
    });
    const newEdges: CanvasEdge[] = (payload.edges ?? [])
      .map((e, i) => {
        const src = idMap.get(e.source);
        const tgt = idMap.get(e.target);
        if (!src || !tgt) return null;
        return {
          id: `e_${Date.now().toString(36)}_${i}`,
          source: src,
          target: tgt,
          when: e.when,
        } as CanvasEdge;
      })
      .filter((e): e is CanvasEdge => e !== null);
    useCanvasStore.setState({
      nodes: [...s.nodes, ...newNodes],
      edges: [...s.edges, ...newEdges],
      selectedNodeIds: newNodes.map((n) => n.id),
      selectedEdgeId: null,
      dirty: true,
    });
    toast.info(`已粘贴 ${newNodes.length} 个节点`);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) {
        // 允许保存快捷键穿透
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          onSave?.();
        }
        return;
      }
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const s = useCanvasStore.getState();

      if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); s.undo(); return; }
      if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); s.redo(); return; }
      if (mod && k === 'c') { e.preventDefault(); copySelection(); return; }
      if (mod && k === 'v') { e.preventDefault(); pasteFromClipboard(); return; }
      if (mod && k === 'd') {
        e.preventDefault();
        // 优先用 store 的 in-place duplicate(更紧凑); 失败时退到剪贴板
        const created = s.duplicateSelection();
        if (created.length === 0) { copySelection(); pasteFromClipboard(); }
        return;
      }
      if (mod && k === 'a') { e.preventDefault(); s.selectAll(); return; }
      if (mod && k === 's') { e.preventDefault(); onSave?.(); return; }
      if (k === 'delete' || k === 'backspace') {
        if (s.selectedNodeIds.length > 0 || s.selectedEdgeId) {
          e.preventDefault();
          s.deleteSelection();
        }
        return;
      }
      if (k === 'escape') {
        e.preventDefault();
        s.clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, onSave, copySelection, pasteFromClipboard]);
}
