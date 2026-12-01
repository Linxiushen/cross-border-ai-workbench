'use client';

/**
 * WorkflowCanvasV2 —— 工作流构建器主体, 由 canvas-store 驱动.
 *
 * 内部布局:
 *   ┌──────── CanvasToolbar (吸顶) ────────┐
 *   │                                       │
 *   │ ┌──────┐ ┌────────────────┐ ┌──────┐ │
 *   │ │ pale │ │   React Flow   │ │ cfg  │ │
 *   │ │ tte  │ │  + minimap     │ │ panel│ │
 *   │ └──────┘ └────────────────┘ └──────┘ │
 *   └───────────────────────────────────────┘
 *
 * 与老版本的差别:
 *   - 单一事实来源 = canvas-store, 无状态升降
 *   - 节点/边自带自定义渲染器(node-renderer, edge-renderer)
 *   - 工具栏 + 状态栏 + 校验徽章一体, 没有外层 header
 *   - 拖入式新增:从 palette drag → 释放到画布坐标
 *   - 多选 + ringClaude 选中态
 *   - 撤销/重做/复制/粘贴/全选/删除 全套快捷键
 */

import {
  useCallback, useEffect, useMemo, useRef,
} from 'react';
import {
  Background, Controls, ReactFlow, ReactFlowProvider,
  applyEdgeChanges, applyNodeChanges,
  type Edge, type Node, type Connection, type NodeChange, type EdgeChange,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCanvasStore, shortId, type CanvasNode } from '@/lib/workflow-engine/canvas-store';
import { useCanvasKeyboard } from '@/hooks/use-canvas-keyboard';
import type { CatalogAction } from '@/lib/workflow-engine-meta';
import type { WfValidationResult } from '@/lib/api-ext';
import { NodePalette } from '../palette/node-palette';
import { NODE_TYPES, toReactFlowNode, type RFNodeData } from './node-renderer';
import { EDGE_TYPES } from './edge-renderer';
import { CanvasMinimap } from './minimap';
import { CanvasToolbar } from './canvas-toolbar';
import { NodeConfigPanel, type NodeIssues } from '../config/node-config-panel';
import { STICKY_TYPE, paletteLabelOf } from '../palette/palette-categories';

interface Props {
  catalog: CatalogAction[];
  /** 当前校验结果, 由外层节流后传入 */
  validation: WfValidationResult | null;
  saving: boolean;
  onSave: () => void;
  onCancel?: () => void;
  readOnly?: boolean;
  editing: boolean;
  /** nodeId → 该节点最近一次 run 的产出(只读时用作 debug tab) */
  lastStepOutputs?: Record<string, unknown>;
  onRunFromHere?: (nodeId: string) => void;
  /** webhook URL base 用于触发器编辑器 */
  webhookBaseUrl?: string;
  /**
   * 移动端只读预览模式:
   *   - 隐藏 NodePalette / NodeConfigPanel / Minimap / toolbar 编辑按钮
   *   - 锁定节点拖拽 + 连线, 仅允许 pan/zoom
   *   - 仍允许选中节点(后续可挂 bottom-sheet 展示节点 detail)
   */
  mobileViewer?: boolean;
}

/** 把校验结果按节点归并 */
function indexIssues(v: WfValidationResult | null): Record<string, NodeIssues> {
  const m: Record<string, NodeIssues> = {};
  if (!v) return m;
  const ensure = (id: string) => (m[id] ??= { errors: [], warnings: [], missing: [] });
  for (const e of v.errors) {
    if (!e.nodeId) continue;
    ensure(e.nodeId).errors.push(e.message);
    if (e.code === 'missing_param') {
      const f = e.message.match(/参数 '([^']+)'/)?.[1];
      if (f) ensure(e.nodeId).missing.push(f);
    }
  }
  for (const w of v.warnings) if (w.nodeId) ensure(w.nodeId).warnings.push(w.message);
  return m;
}

/** 简易拓扑分层自动布局, 与老版本逻辑等价 */
function autoLayout(nodes: CanvasNode[], edges: { source: string; target: string }[]): Record<string, { x: number; y: number }> {
  const parents = new Map<string, string[]>();
  nodes.forEach((n) => parents.set(n.id, []));
  edges.forEach((e) => parents.get(e.target)?.push(e.source));
  const placed = new Set<string>();
  const pos: Record<string, { x: number; y: number }> = {};
  let layer = 0; let guard = 0;
  while (placed.size < nodes.length && guard++ < 200) {
    const row = nodes.filter((n) => !placed.has(n.id) && (parents.get(n.id) ?? []).every((p) => placed.has(p)));
    if (row.length === 0) {
      nodes.filter((n) => !placed.has(n.id)).forEach((n, i) => {
        pos[n.id] = { x: layer * 260, y: i * 130 };
        placed.add(n.id);
      });
      break;
    }
    row.forEach((n, i) => {
      pos[n.id] = { x: layer * 260, y: i * 130 };
      placed.add(n.id);
    });
    layer++;
  }
  return pos;
}

function CanvasInner({
  catalog, validation, saving, onSave, onCancel, editing, readOnly,
  lastStepOutputs, onRunFromHere, webhookBaseUrl, mobileViewer,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();

  // 订阅 store
  const nodes = useCanvasStore((s) => s.nodes);
  const edges = useCanvasStore((s) => s.edges);
  const inputs = useCanvasStore((s) => s.inputs);
  const selectedNodeIds = useCanvasStore((s) => s.selectedNodeIds);
  const selectedEdgeId = useCanvasStore((s) => s.selectedEdgeId);
  const runStatus = useCanvasStore((s) => s.runStatus);

  const addNode = useCanvasStore((s) => s.addNode);
  const patchNodePosition = useCanvasStore((s) => s.patchNodePosition);
  const selectNode = useCanvasStore((s) => s.selectNode);
  const selectEdge = useCanvasStore((s) => s.selectEdge);
  const clearSelection = useCanvasStore((s) => s.clearSelection);
  const addEdge = useCanvasStore((s) => s.addEdge);
  const deleteNode = useCanvasStore((s) => s.deleteNode);
  const deleteEdge = useCanvasStore((s) => s.deleteEdge);

  // 派生 schema map / issues map
  const schemaByType = useMemo(() => new Map(catalog.map((a) => [a.type, a.paramsSchema ?? {}])), [catalog]);
  const issuesByNode = useMemo(() => indexIssues(editing ? validation : null), [editing, validation]);
  const inputsKeys = useMemo(() => Object.keys(inputs ?? {}), [inputs]);

  // 全局快捷键(包括 Ctrl/⌘+S)
  useCanvasKeyboard({ onSave, enabled: editing && !readOnly });

  // Definitions load after this canvas mounts. Derive missing positions for display
  // so hydration cannot leave every node at the origin or mark a new view as dirty.
  const fallbackPositions = useMemo(() => autoLayout(nodes, edges), [nodes, edges]);

  // 把 store 投射给 react-flow
  const rfNodes = useMemo<Node<RFNodeData>[]>(() =>
    nodes.map((n) => toReactFlowNode(
      n.position ? n : { ...n, position: fallbackPositions[n.id] ?? { x: 0, y: 0 } },
      schemaByType.get(n.type),
      runStatus[n.id],
      issuesByNode[n.id],
      selectedNodeIds.includes(n.id),
    )),
  [nodes, fallbackPositions, schemaByType, runStatus, issuesByNode, selectedNodeIds]);

  const rfEdges = useMemo<Edge[]>(() =>
    edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'conditional',
      animated: !e.when,
      selected: e.id === selectedEdgeId,
      data: { when: e.when },
    })),
  [edges, selectedEdgeId]);

  // 节点变化:位置 / 选中 / 删除 透传到 store
  const onNodesChange = useCallback((cs: NodeChange[]) => {
    // 让 reactflow 内部应用一次, 拿到 next position 再回写 store
    const nextRf = applyNodeChanges(cs, rfNodes) as Node<RFNodeData>[];
    for (const c of cs) {
      if (c.type === 'position' && c.position) {
        patchNodePosition(c.id, c.position);
      } else if (c.type === 'remove') {
        deleteNode(c.id);
      } else if (c.type === 'select') {
        // 多选 = 累加; 单选 = 替换
        const additive = nextRf.filter((n) => n.selected).length > 1;
        if (c.selected) selectNode(c.id, { additive });
        else if (selectedNodeIds.length === 1 && selectedNodeIds[0] === c.id) selectNode(null);
      }
    }
  }, [rfNodes, patchNodePosition, deleteNode, selectNode, selectedNodeIds]);

  const onEdgesChange = useCallback((cs: EdgeChange[]) => {
    applyEdgeChanges(cs, rfEdges);
    for (const c of cs) {
      if (c.type === 'remove') deleteEdge(c.id);
      else if (c.type === 'select') {
        if (c.selected) selectEdge(c.id);
        else if (selectedEdgeId === c.id) selectEdge(null);
      }
    }
  }, [rfEdges, deleteEdge, selectEdge, selectedEdgeId]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return;
    const eid = `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    addEdge({ id: eid, source: c.source, target: c.target });
  }, [addEdge]);

  // 从 palette drag → drop 到画布
  const onDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    if (readOnly) return;
    const type = event.dataTransfer.getData('application/x-neptune-node');
    if (!type) return;
    const wrapper = wrapRef.current; if (!wrapper) return;
    const rect = wrapper.getBoundingClientRect();
    const position = flow.screenToFlowPosition({ x: event.clientX - rect.left, y: event.clientY - rect.top });
    const taken = new Set(nodes.map((n) => n.id));
    const id = shortId(type, taken);
    const isSticky = type === STICKY_TYPE;
    const node: CanvasNode = isSticky
      ? { id, type: STICKY_TYPE, label: '便签', params: {}, stickyText: '在这里写注释…', position }
      : { id, type, label: paletteLabelOf(type), params: {}, position };
    addNode(node);
  }, [flow, addNode, nodes, readOnly]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  // palette 点击 = 加在中心略偏右
  const addByType = useCallback((type: string) => {
    if (readOnly) return;
    const taken = new Set(nodes.map((n) => n.id));
    const id = shortId(type, taken);
    const bounds = wrapRef.current?.getBoundingClientRect();
    const center = flow.screenToFlowPosition({
      x: (bounds?.left ?? 0) + (bounds?.width ?? 600) / 2,
      y: (bounds?.top ?? 0) + (bounds?.height ?? 440) / 2,
    });
    const isSticky = type === STICKY_TYPE;
    const node: CanvasNode = isSticky
      ? { id, type: STICKY_TYPE, label: '便签', params: {}, stickyText: '在这里写注释…', position: center }
      : { id, type, label: paletteLabelOf(type), params: {}, position: center };
    addNode(node);
  }, [flow, addNode, nodes, readOnly]);

  // 自动布局命令
  const relayout = useCallback(() => {
    const layout = autoLayout(nodes, edges);
    nodes.forEach((n) => {
      const next = layout[n.id]; if (next) patchNodePosition(n.id, next);
    });
    setTimeout(() => flow.fitView({ duration: 280, maxZoom: 1, padding: { left: editing && !readOnly && !mobileViewer ? '256px' : '32px', right: '32px', top: '56px', bottom: '64px' } }), 60);
  }, [nodes, edges, patchNodePosition, flow, editing, readOnly, mobileViewer]);

  // issueMap for minimap
  const minimapIssueMap = useMemo(() => {
    const out: Record<string, { hasError?: boolean; hasWarn?: boolean }> = {};
    Object.entries(issuesByNode).forEach(([id, i]) => {
      out[id] = {
        hasError: (i.errors.length + (i.missing?.length ?? 0)) > 0,
        hasWarn: i.warnings.length > 0,
      };
    });
    return out;
  }, [issuesByNode]);

  // 选中节点/边 的派生
  const selectedNode = selectedNodeIds.length === 1
    ? nodes.find((n) => n.id === selectedNodeIds[0]) ?? null
    : null;
  const selectedEdge = selectedEdgeId
    ? edges.find((e) => e.id === selectedEdgeId) ?? null
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-cream-100 p-2 sm:p-3">
      {!mobileViewer && (
        <CanvasToolbar
          validation={validation}
          saving={saving}
          onSave={onSave}
          onCancel={onCancel}
          onAddSticky={() => addByType(STICKY_TYPE)}
          onAutoLayout={relayout}
          editing={editing && !readOnly}
        />
      )}

      {/* 画布全幅铺满, 目录/参数浮在其上 —— 无限画布 */}
      <div
        ref={wrapRef}
        className="material-inset relative min-h-0 flex-1 overflow-hidden rounded-[24px]"
        onDrop={onDrop}
        onDragOver={onDragOver}
      >
        <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => selectNode(n.id)}
            onEdgeClick={(_, e) => selectEdge(e.id)}
            onPaneClick={() => clearSelection()}
            multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
            selectionOnDrag={!mobileViewer}
            panOnDrag={mobileViewer ? true : [1, 2]}
            nodesDraggable={!mobileViewer}
            nodesConnectable={!mobileViewer}
            elementsSelectable
            zoomOnScroll
            proOptions={{ hideAttribution: true }}
            fitView
            fitViewOptions={{ maxZoom: 1, padding: { left: editing && !readOnly && !mobileViewer ? '256px' : '32px', right: '32px', top: '56px', bottom: '64px' } }}
            minZoom={0.2}
            maxZoom={2.5}
          >
            <Background gap={24} size={1.3} color="var(--canvas-grid)" />
            <Controls showInteractive={false} className="!bg-white !overflow-hidden !border !border-white !rounded-2xl !shadow-card" />
            {!mobileViewer && <CanvasMinimap issueMap={minimapIssueMap} runStatus={runStatus} />}
          </ReactFlow>

          {nodes.length === 0 && !mobileViewer && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-center text-ink-400 max-w-xs">
                <div className="text-4xl mb-2">⊕</div>
                <div className="text-sm font-medium text-ink-600 mb-1">从左侧目录加入节点</div>
                <div className="text-[12px] leading-relaxed">
                  点击或拖入画布即可;<br/>连线表示数据流动方向.
                </div>
              </div>
            </div>
          )}
          {nodes.length === 0 && mobileViewer && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-sm text-ink-400">暂无节点</div>
            </div>
          )}

          {/* 浮层:节点目录(左) —— 自带 bg/border, 只补定位 + 阴影 */}
          {editing && !readOnly && !mobileViewer && (
            <NodePalette
              catalog={catalog}
              onAdd={addByType}
              className="absolute top-4 left-4 z-20 w-52 max-h-[calc(100%-2rem)]"
            />
          )}

          {/* 浮层:参数面板(右) —— 选中节点/边时才出现, 其余时间画布无遮挡 */}
          {!mobileViewer && (selectedNode || selectedEdge) && (
            <aside className="material-card absolute top-4 right-4 z-20 flex max-h-[calc(100%-2rem)] w-80 flex-col overflow-hidden rounded-[24px]">
              <NodeConfigPanel
                selectedNode={selectedNode}
                selectedEdge={selectedEdge}
                allNodes={nodes}
                schemaByType={schemaByType}
                issue={selectedNode ? issuesByNode[selectedNode.id] : undefined}
                inputsKeys={inputsKeys}
                lastStepOutputs={selectedNode ? lastStepOutputs?.[selectedNode.id] : undefined}
                readOnly={readOnly}
                onRunFromHere={onRunFromHere}
                webhookBaseUrl={webhookBaseUrl}
              />
            </aside>
          )}
      </div>
    </div>
  );
}

export function WorkflowCanvasV2(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
