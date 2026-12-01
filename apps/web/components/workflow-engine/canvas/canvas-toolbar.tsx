'use client';

/**
 * CanvasToolbar —— 画布上方的吸顶工具栏 + 沉浸式状态栏.
 *
 *   左:  undo / redo / 自动布局 / 加便签 / 复制 / 粘贴 / 全选 / 删除
 *   中:  缩放 fit / +/- / 100%
 *   右:  dirty 状态 · 错/警计数 · 保存按钮
 *
 * 这是个"瘦"组件 —— 仅根据 store 与 react-flow 的 viewport API 渲染按钮.
 */

import { useReactFlow } from '@xyflow/react';
import { useCanvasStore } from '@/lib/workflow-engine/canvas-store';
import { useCanvasHistory } from '@/hooks/use-canvas-history';
import type { WfValidationResult } from '@/lib/api-ext';

interface Props {
  validation: WfValidationResult | null;
  saving: boolean;
  onSave: () => void;
  onCancel?: () => void;
  onAddSticky: () => void;
  onAutoLayout: () => void;
  /** 启用编辑相关按钮; readOnly 时只显示缩放 + 状态 */
  editing: boolean;
}

export function CanvasToolbar({
  validation, saving, onSave, onCancel, onAddSticky, onAutoLayout, editing,
}: Props) {
  const { canUndo, canRedo, undo, redo } = useCanvasHistory();
  const dirty = useCanvasStore((s) => s.dirty);
  const selectedCount = useCanvasStore((s) => s.selectedNodeIds.length);
  const selectedEdge = useCanvasStore((s) => s.selectedEdgeId);
  const selectAll = useCanvasStore((s) => s.selectAll);
  const deleteSelection = useCanvasStore((s) => s.deleteSelection);
  const duplicate = useCanvasStore((s) => s.duplicateSelection);

  const flow = useReactFlow();

  const errCount = validation?.errors?.length ?? 0;
  const warnCount = validation?.warnings?.length ?? 0;

  return (
    <div className="material-card flex min-h-14 shrink-0 flex-wrap items-center gap-1.5 rounded-[20px] px-4 py-2 text-xs">
      {editing && (
        <div className="flex items-center gap-1">
          <ToolBtn onClick={undo} disabled={!canUndo} title="撤销 (Ctrl/⌘+Z)">↶</ToolBtn>
          <ToolBtn onClick={redo} disabled={!canRedo} title="重做 (Ctrl/⌘+⇧+Z)">↷</ToolBtn>
          <Sep />
          <ToolBtn onClick={onAutoLayout} title="按拓扑层重新排布">⤧ 布局</ToolBtn>
          <ToolBtn onClick={onAddSticky} title="加便签">＋ 便签</ToolBtn>
          <Sep />
          <ToolBtn onClick={() => duplicate()} disabled={selectedCount === 0} title="复制选中 (Ctrl/⌘+D)">複</ToolBtn>
          <ToolBtn onClick={selectAll} title="全选 (Ctrl/⌘+A)">⊞ 全选</ToolBtn>
          <ToolBtn
            onClick={deleteSelection}
            disabled={selectedCount === 0 && !selectedEdge}
            title="删除选中 (Del)"
            danger
          >✕</ToolBtn>
          <Sep />
        </div>
      )}

      <div className="flex items-center gap-0.5">
        <ToolBtn onClick={() => flow.fitView({ duration: 220, maxZoom: 1, padding: { left: editing ? '256px' : '32px', right: '32px', top: '56px', bottom: '64px' } })} title="自适应">⛶</ToolBtn>
        <ToolBtn onClick={() => flow.zoomTo(1, { duration: 200 })} title="100%">⊙</ToolBtn>
        <ToolBtn onClick={() => flow.zoomIn({ duration: 200 })} title="放大">＋</ToolBtn>
        <ToolBtn onClick={() => flow.zoomOut({ duration: 200 })} title="缩小">－</ToolBtn>
      </div>

      <div className="flex-1" />

      {(errCount > 0 || warnCount > 0) && (
        <div className="flex items-center gap-1">
          {errCount > 0 && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
              ✕ {errCount} 错误
            </span>
          )}
          {warnCount > 0 && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
              ⚠ {warnCount} 警告
            </span>
          )}
        </div>
      )}

      {editing && (
        <>
          <span
            className="inline-flex items-center gap-1.5 text-[11px] text-ink-500 mr-1"
            title={dirty ? '尚有未保存更改' : '已保存'}
          >
            <span className={`w-2 h-2 rounded-full ${dirty ? 'bg-claude-orange animate-pulse' : 'bg-emerald-500'}`} />
            {dirty ? '未保存' : '已保存'}
          </span>
          {onCancel && (
            <button
              type="button" onClick={onCancel}
              className="rounded-full border border-cream-400 px-4 py-2 text-xs hover:bg-cream-50"
            >取消</button>
          )}
          <button
            type="button" onClick={onSave}
            disabled={saving || errCount > 0 || !dirty}
            className="rounded-full bg-ink-900 px-5 py-2 text-xs font-medium text-white transition-colors hover:bg-ink-800 disabled:opacity-40"
            title={errCount > 0 ? '修复错误后才能保存' : '保存为新版本'}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </>
      )}
    </div>
  );
}

function ToolBtn({
  children, onClick, disabled, title, danger,
}: { children: React.ReactNode; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean }) {
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} title={title}
      className={
        'min-h-8 px-2.5 py-1.5 rounded-full border text-[11px] transition-colors ' +
        (danger
          ? 'border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:hover:bg-transparent'
          : 'border-transparent bg-cream-100 text-ink-700 hover:border-ink-300 disabled:opacity-30 disabled:hover:border-cream-400')
      }
    >
      {children}
    </button>
  );
}

function Sep() {
  return <span className="w-px h-4 bg-cream-400 mx-0.5" aria-hidden />;
}
