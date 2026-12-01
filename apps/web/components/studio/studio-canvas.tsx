'use client';

/**
 * StudioCanvas —— Studio 的 DAG 画布(@xyflow/react,与 /workflows 同一套理念,但
 * 节点是图像 AI 能力,边表示"上游 output → 下游 source")。
 *
 * 职责:
 *   - 维护 ReactFlow 的 nodes / edges 状态
 *   - 接受左侧能力卡 drop → 加节点
 *   - 接受边连接 → 通知父组件更新 hasUpstream / 解析 source
 *   - 自下而上把每个 node 的 onChange/onRun/onDelete/onUpload/onPreview 注入到 data
 *   - 校验环 / 给顶部 status 用
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow, ReactFlowProvider, addEdge, applyNodeChanges, applyEdgeChanges,
  Background, Controls, MiniMap, useReactFlow,
  type Node, type Edge, type Connection, type NodeChange, type EdgeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { ImageNode, type ImageNodeData } from './image-node';
import { FEATURES, type FeatureCode } from '@linkfox/shared';
import type { DagEdge, NodeRuntime } from '@/lib/studio/dag-runtime';
import { hasCycle as dagHasCycle, orphans as dagOrphans } from '@/lib/studio/dag-runtime';

export type StudioNode = Node<ImageNodeData>;
export type StudioEdge = Edge;

const NODE_TYPES = { image: ImageNode };

interface Props {
  nodes: StudioNode[];
  edges: StudioEdge[];
  onNodes: (nodes: StudioNode[]) => void;
  onEdges: (edges: StudioEdge[]) => void;
  /** 选中节点(供右栏显示参数) */
  selectedNodeId: string | null;
  onSelect: (id: string | null) => void;
  /** 拖入能力卡时的回调(preset id 优先,featureCode 兜底) */
  onDropFeature: (
    info: { presetId?: string; featureCode: FeatureCode },
    pos: { x: number; y: number },
  ) => void;
  /** 节点级回调注入 */
  onNodeChange: (id: string, patch: Partial<ImageNodeData>) => void;
  onNodeRun: (id: string) => void;
  onNodeDelete: (id: string) => void;
  onNodeUploadClick: (id: string) => void;
  onPreview: (url: string) => void;
}

export function StudioCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function CanvasInner({
  nodes, edges, onNodes, onEdges,
  selectedNodeId, onSelect,
  onDropFeature,
  onNodeChange, onNodeRun, onNodeDelete, onNodeUploadClick, onPreview,
}: Props) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [dropHot, setDropHot] = useState(false);
  const { screenToFlowPosition } = useReactFlow();

  // 把外部回调注入到每个 node 的 data —— ReactFlow 只渲染 data
  const renderedNodes: StudioNode[] = useMemo(() => {
    const incomingTargets = new Set(edges.map((e) => e.target));
    return nodes.map((n) => ({
      ...n,
      data: {
        ...n.data,
        hasUpstream: incomingTargets.has(n.id),
        onChange: (patch: Partial<ImageNodeData>) => onNodeChange(n.id, patch),
        onRun: () => onNodeRun(n.id),
        onDelete: () => onNodeDelete(n.id),
        onUploadClick: () => onNodeUploadClick(n.id),
        onPreview,
      },
    }));
  }, [nodes, edges, onNodeChange, onNodeRun, onNodeDelete, onNodeUploadClick, onPreview]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    onNodes(applyNodeChanges(changes, nodes) as StudioNode[]);
  }, [nodes, onNodes]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    onEdges(applyEdgeChanges(changes, edges));
  }, [edges, onEdges]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return;
    if (c.source === c.target) return;
    // 限制:每个 target 只接 1 个 source(简化数据流;多 source 留给将来扩展)
    const filtered = edges.filter((e) => e.target !== c.target);
    onEdges(addEdge({ ...c, animated: true, style: { stroke: 'rgb(var(--fg-muted) / 0.45)', strokeWidth: 1.5 } }, filtered));
  }, [edges, onEdges]);

  // Screen coordinates must pass through the current pan/zoom transform.
  function onDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!dropHot) setDropHot(true);
  }
  function onDragLeave(e: React.DragEvent) {
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      setDropHot(false);
    }
  }
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDropHot(false);
    const presetId = e.dataTransfer.getData('application/x-neptune-preset-id');
    const code =
      e.dataTransfer.getData('application/x-neptune-feature') ||
      e.dataTransfer.getData('text/plain');
    if (!code) return;
    const meta = FEATURES.find((f) => f.code === code);
    if (!meta) return;
    const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    onDropFeature(
      { presetId: presetId || undefined, featureCode: meta.code },
      { x: position.x - 140, y: position.y - 40 },
    );
  }

  return (
    <div
      ref={wrapperRef}
      className={`relative min-h-0 min-w-0 flex-1 ${dropHot ? 'ring-4 ring-inset ring-claude-orange/40' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropHot && (
        <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-full bg-ink-900 text-white text-sm font-medium shadow-lift inline-flex items-center gap-2">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
            释放鼠标以加节点
          </div>
        </div>
      )}

      <ReactFlow
        nodes={renderedNodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_, n) => onSelect(n.id)}
        onPaneClick={() => onSelect(null)}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: '48px' }}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={['Backspace', 'Delete']}
        nodesDraggable
        nodesConnectable
      >
        <Background gap={24} size={1.3} color="var(--canvas-grid)" />
        <Controls showInteractive={false} fitViewOptions={{ maxZoom: 1, padding: '48px' }} className="!overflow-hidden !rounded-2xl !border !border-white !shadow-card" />
        <MiniMap
          pannable
          zoomable
          maskColor="var(--canvas-mask)"
          nodeColor={(n) => {
            const cat = (n.data as ImageNodeData).category;
            return cat === 'product' ? '#0F8F6F' : cat === 'model' ? '#7c3aed' : cat === 'video' ? '#d97706' : '#0d9488';
          }}
          className="!bg-white/95 !rounded-2xl !border !border-white !shadow-card max-sm:!hidden"
        />
      </ReactFlow>

      {/* 状态:节点/连线/校验 */}
      <StatusOverlay nodes={nodes} edges={edges} />
    </div>
  );
}

function StatusOverlay({ nodes, edges }: { nodes: StudioNode[]; edges: StudioEdge[] }) {
  const dagNodes = nodes.map((n) => ({ id: n.id })) as any;
  const dagEdges: DagEdge[] = edges.map((e) => ({ source: e.source, target: e.target }));
  const cycle = dagHasCycle(dagNodes, dagEdges);
  const orphanCount = nodes.length > 1 ? dagOrphans(dagNodes, dagEdges).length : 0;
  const failedCount = nodes.filter((n) => (n.data.runtime?.status === 'failed')).length;
  const doneCount = nodes.filter((n) => (n.data.runtime?.status === 'done')).length;
  const runningCount = nodes.filter((n) => {
    const s = n.data.runtime?.status;
    return s === 'queued' || s === 'running';
  }).length;

  return (
    <div className="absolute top-2 left-2 z-20 flex items-center gap-2 text-[11px] pointer-events-none">
      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/95 border border-cream-300 text-ink-500 shadow-soft tabular-nums">
        {nodes.length} 节点 · {edges.length} 连线
      </span>
      {runningCount > 0 && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-claude-50 border border-claude-200 text-claude-700 shadow-soft">
          <span className="w-1.5 h-1.5 rounded-full bg-claude-500 animate-pulse" />
          {runningCount} 运行中
        </span>
      )}
      {doneCount > 0 && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 shadow-soft">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          {doneCount} 完成
        </span>
      )}
      {failedCount > 0 && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-red-50 border border-red-200 text-red-700 shadow-soft">
          {failedCount} 失败
        </span>
      )}
      {cycle && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 shadow-soft">
          ⚠ 存在循环依赖
        </span>
      )}
      {orphanCount > 0 && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-700 shadow-soft">
          {orphanCount} 个孤立节点
        </span>
      )}
    </div>
  );
}

// ─── 工厂:构建一个新的 ImageNode RF Node ───────────────────────────
let _idCounter = 0;
export function makeImageNode(opts: {
  featureCode: FeatureCode;
  position: { x: number; y: number };
  /** 可选 preset:从 NODE_CATALOG 拖入时,预填 label / prompt / count */
  preset?: {
    label?: string;
    prompt?: string;
    defaultCount?: number;
  };
}): StudioNode {
  const meta = FEATURES.find((f) => f.code === opts.featureCode);
  if (!meta) throw new Error(`unknown feature code ${opts.featureCode}`);
  const id = `n_${Date.now().toString(36)}_${(_idCounter++).toString(36)}`;
  return {
    id,
    type: 'image',
    position: opts.position,
    data: {
      featureCode: opts.featureCode,
      featureLabel: opts.preset?.label ?? meta.label,
      category: meta.category as ImageNodeData['category'],
      prompt: opts.preset?.prompt ?? '',
      count: opts.preset?.defaultCount ?? meta.defaultCount ?? 1,
      acceptsSource: Boolean(meta.acceptsSource),
      hasUpstream: false,
    },
  };
}
