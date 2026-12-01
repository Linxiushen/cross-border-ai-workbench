'use client';

/**
 * EngineBuilder —— workflow-engine(强 agentic 引擎)的可视化编辑器。
 *
 * 与 components/workflow/workflow-canvas.tsx(面向另一套 `workflow` 后端、固定 6 工具)不同,
 * 这个 builder 由 `/workflow-engine/actions` 的**完整 27 节点目录**驱动:
 *   - 左侧调色板按分类(智能体 / LLM / 数据 / 控制 / 工具 / IO)分组,点击加节点
 *   - 画布用 @xyflow/react 拖拽布局,自定义节点按分类配色,叠加运行状态(成功/失败/运行中)
 *   - 右侧面板:选中节点 → 由 paramsSchema 动态生成参数表单 + 高级(重试/超时/容错);
 *               选中边 → 编辑 when 守卫表达式(用于 branch/switch/llm_route 分流)
 *   - 校验高亮:把 /validate 的 error/warning 直接标到对应节点上
 *
 * 节点位置不入库(后端 WorkflowDefinition 无 position 字段),每次加载按拓扑层自动布局。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow, ReactFlowProvider, addEdge, applyNodeChanges, applyEdgeChanges,
  Background, Controls, MiniMap, Handle, Position,
  type Node, type Edge, type Connection, type NodeChange, type EdgeChange, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  CatalogAction, groupActions, colorOf, labelOf, categoryOf, CATEGORIES, STEP_STATUS,
} from '@/lib/workflow-engine-meta';
import { NodeParamForm } from './node-param-form';

export interface EngineNodeDef {
  id: string;
  type: string;
  label?: string;
  params: Record<string, any>;
  retries?: number;
  continueOnError?: boolean;
  timeoutSec?: number;
  /** 可视化字段:用户自定义节点边框配色(覆盖分类色) */
  colorOverride?: string;
  /** sticky 类型专用:便签正文 */
  stickyText?: string;
}
export interface EngineEdgeDef { from: string; to: string; when?: string }
export interface EngineDefinition { nodes: EngineNodeDef[]; edges: EngineEdgeDef[]; inputs?: Record<string, any> }

export interface NodeIssues { errors: string[]; warnings: string[]; missing: string[] }

/** sticky note 节点伪类型 —— 不进入后端 catalog,仅用于画布注释 */
export const STICKY_TYPE = 'sticky';

interface Props {
  catalog: CatalogAction[];
  definition: EngineDefinition;
  onChange?: (def: EngineDefinition) => void;
  /** nodeId → 运行状态(回放某次 run 时着色) */
  runStatus?: Record<string, string>;
  /** nodeId → 校验问题 */
  issuesByNode?: Record<string, NodeIssues>;
  readOnly?: boolean;
  /** "从此节点重跑":点击节点上下文菜单的 Run-from-here 时回调,由外层路由触发 dispatch */
  onRunFromHere?: (nodeId: string) => void;
  /** 外层提交后调此清掉 dirty 圆点 */
  savedSignal?: number;
}

interface RFData extends Record<string, unknown> {
  def: EngineNodeDef;
  schema: Record<string, any>;
  status?: string;
  issue?: NodeIssues;
}

/** 节点配色预设(右键菜单"标色"用,呼应 cream/ink/claude-orange 色板) */
const COLOR_TAGS = [
  { name: '默认', value: '' },
  { name: '橙', value: '#d97757' },
  { name: '青', value: '#0891b2' },
  { name: '绿', value: '#0d9488' },
  { name: '紫', value: '#7c3aed' },
  { name: '灰', value: '#64748b' },
];

// ─── 自定义节点 ───
function EngineNode({ data, selected }: NodeProps) {
  const d = data as RFData;
  const color = d.def.colorOverride || colorOf(d.def.type);
  const filled = Object.values(d.def.params ?? {}).filter((v) => v !== '' && v != null && !(Array.isArray(v) && v.length === 0)).length;
  const st = d.status ? STEP_STATUS[d.status] : undefined;
  const errCount = (d.issue?.errors?.length ?? 0) + (d.issue?.missing?.length ?? 0);
  const warnCount = d.issue?.warnings?.length ?? 0;
  const ring = st ? st.ring : errCount > 0 ? '#dc2626' : warnCount > 0 ? '#d97706' : selected ? color : 'transparent';
  return (
    <div
      className="material-card min-w-[180px] rounded-[20px] border px-4 py-3"
      style={{ borderColor: color, boxShadow: ring !== 'transparent' ? `0 0 0 2px ${ring}55` : undefined }}
    >
      <Handle type="target" position={Position.Left} className="!w-2 !h-2 !border-white" style={{ background: color }} />
      <div className="flex items-center justify-between gap-2">
        <div className="text-[9px] uppercase tracking-wider font-mono" style={{ color }}>{d.def.type}</div>
        {st && <span className={`text-[9px] px-1 rounded ${st.badge}`}>{st.label}</span>}
        {!st && errCount > 0 && <span title="校验错误" className="text-[9px] px-1 rounded bg-red-100 text-red-700">✕ {errCount}</span>}
        {!st && errCount === 0 && warnCount > 0 && <span title="校验警告" className="text-[9px] px-1 rounded bg-amber-100 text-amber-700">⚠ {warnCount}</span>}
      </div>
      <div className="text-sm font-medium text-ink-900 leading-tight mt-0.5">{d.def.label || labelOf(d.def.type)}</div>
      <div className="text-[10px] mt-1 text-ink-400">{filled} 参数{d.def.retries ? ` · 重试${d.def.retries}` : ''}</div>
      <Handle type="source" position={Position.Right} className="!w-2 !h-2 !border-white" style={{ background: color }} />
    </div>
  );
}

/** Sticky note 节点 —— 黄色便签,自由文本注释,不参与执行(后端会忽略 type=sticky) */
function StickyNode({ data, selected }: NodeProps) {
  const d = data as RFData;
  const text = d.def.stickyText ?? d.def.label ?? '在这里写注释…';
  return (
    <div
      className="rounded-md px-2.5 py-2 min-w-[160px] max-w-[260px] border border-amber-300"
      style={{
        background: d.def.colorOverride || '#fef9c3',
        color: '#3c332b',
        boxShadow: selected ? '0 0 0 2px #d9775755' : '0 1px 2px rgba(0,0,0,0.06)',
      }}
    >
      <div className="text-[9px] uppercase tracking-wider font-mono text-[#835d24] mb-0.5">便签</div>
      <div className="text-[12px] whitespace-pre-wrap leading-snug">{text}</div>
    </div>
  );
}
const NODE_TYPES = { engine: EngineNode, sticky: StickyNode };

// ─── 拓扑分层自动布局 ───
function layout(def: EngineDefinition): Record<string, { x: number; y: number }> {
  const parents = new Map<string, string[]>();
  def.nodes.forEach((n) => parents.set(n.id, []));
  def.edges.forEach((e) => parents.get(e.to)?.push(e.from));
  const placed = new Set<string>();
  const pos: Record<string, { x: number; y: number }> = {};
  let layer = 0, guard = 0;
  while (placed.size < def.nodes.length && guard++ < 100) {
    const row = def.nodes.filter((n) => !placed.has(n.id) && (parents.get(n.id) ?? []).every((p) => placed.has(p)));
    if (row.length === 0) { // 剩下的(环里的)直接铺一层,避免死循环
      def.nodes.filter((n) => !placed.has(n.id)).forEach((n, i) => { pos[n.id] = { x: layer * 230, y: i * 120 }; placed.add(n.id); });
      break;
    }
    row.forEach((n, i) => { pos[n.id] = { x: layer * 230, y: i * 120 }; placed.add(n.id); });
    layer++;
  }
  return pos;
}

/** 工作流剪贴板信道(跨组件实例 / 跨同源 tab 复制粘贴) */
const CLIPBOARD_KEY = 'neptune:engine-clipboard';
/** 历史栈上限,见 README §canvas-undo */
const HISTORY_LIMIT = 50;

interface Snapshot { nodes: Node<RFData>[]; edges: Edge[] }

/** 短 id 生成(避免 Date.now 冲突),仅画布内唯一即可 */
function shortId(prefix: string, taken: Set<string>): string {
  for (let i = 0; i < 30; i++) {
    const id = `${prefix}_${Math.random().toString(36).slice(2, 6)}`;
    if (!taken.has(id)) return id;
  }
  return `${prefix}_${Date.now().toString(36)}`;
}

function CanvasInner({
  catalog, definition, onChange, runStatus, issuesByNode, readOnly, onRunFromHere, savedSignal,
}: Props) {
  const schemaByType = useMemo(() => new Map(catalog.map((a) => [a.type, a.paramsSchema ?? {}])), [catalog]);
  const pos = useMemo(() => layout(definition), [definition]);

  const [nodes, setNodes] = useState<Node<RFData>[]>(() =>
    definition.nodes.map((n) => ({
      id: n.id, type: n.type === STICKY_TYPE ? 'sticky' : 'engine',
      position: pos[n.id] ?? { x: 0, y: 0 },
      data: { def: n, schema: schemaByType.get(n.type) ?? {}, status: runStatus?.[n.id], issue: issuesByNode?.[n.id] },
    })),
  );
  const [edges, setEdges] = useState<Edge[]>(() =>
    definition.edges.map((e, i) => ({
      id: `e${i}_${e.from}_${e.to}`, source: e.from, target: e.to,
      label: e.when ? '⊳ when' : undefined, animated: true,
      data: { when: e.when }, style: { stroke: '#94a3b8' },
    })),
  );
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [dirty, setDirty] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // ─── 历史栈(undo/redo) ───
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastPushAt = useRef(0);
  const suppressHistory = useRef(false); // undo/redo 自身的 set 不再入栈

  const pushHistory = useCallback((snap: Snapshot) => {
    const now = Date.now();
    // 300ms 内的连续修改合并成一条(拖动 / 连续输入)
    if (now - lastPushAt.current < 300 && past.current.length > 0) {
      past.current[past.current.length - 1] = snap;
    } else {
      past.current.push(snap);
      if (past.current.length > HISTORY_LIMIT) past.current.shift();
    }
    lastPushAt.current = now;
    future.current = [];
  }, []);

  /** 包一层 setter:任何主动修改都先把"修改前"快照入栈 */
  const mutate = useCallback((fn: () => void) => {
    if (readOnly) return;
    pushHistory({ nodes, edges });
    fn();
    setDirty(true);
  }, [nodes, edges, pushHistory, readOnly]);

  const undo = useCallback(() => {
    if (past.current.length === 0) return;
    const prev = past.current.pop()!;
    future.current.push({ nodes, edges });
    suppressHistory.current = true;
    setNodes(prev.nodes);
    setEdges(prev.edges);
    setDirty(true);
    setToast('已撤销');
    queueMicrotask(() => { suppressHistory.current = false; });
  }, [nodes, edges]);

  const redo = useCallback(() => {
    if (future.current.length === 0) return;
    const next = future.current.pop()!;
    past.current.push({ nodes, edges });
    suppressHistory.current = true;
    setNodes(next.nodes);
    setEdges(next.edges);
    setDirty(true);
    setToast('已重做');
    queueMicrotask(() => { suppressHistory.current = false; });
  }, [nodes, edges]);

  // 父层 onSave 之后调一次,清掉 dirty 圆点
  useEffect(() => { if (savedSignal !== undefined) setDirty(false); }, [savedSignal]);

  // toast 自动消失
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);

  // 把运行状态 / 校验问题增量刷到节点 data(不重建,保留拖拽位置 / 颜色覆盖)
  useEffect(() => {
    setNodes((nds) => nds.map((n) => ({ ...n, data: { ...n.data, status: runStatus?.[n.id], issue: issuesByNode?.[n.id] } })));
  }, [runStatus, issuesByNode]);

  // 单一数据源:任何变化都向上同步为 EngineDefinition
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    const def: EngineDefinition = {
      nodes: nodes.map((n) => n.data.def),
      edges: edges.map((e) => ({ from: e.source, to: e.target, ...(e.data?.when ? { when: String(e.data.when) } : {}) })),
      inputs: definition.inputs,
    };
    onChangeRef.current?.(def);
  }, [nodes, edges]); // eslint-disable-line react-hooks/exhaustive-deps

  const onNodesChange = useCallback((cs: NodeChange[]) => {
    // 仅在用户主动拖动 / 删除时记历史;选中态变化、内部 dimensions 等不算
    const significant = cs.some((c) => c.type === 'position' || c.type === 'remove');
    if (significant && !suppressHistory.current) pushHistory({ nodes, edges });
    if (significant) setDirty(true);
    setNodes((nds) => applyNodeChanges(cs, nds) as Node<RFData>[]);
  }, [nodes, edges, pushHistory]);

  const onEdgesChange = useCallback((cs: EdgeChange[]) => {
    const significant = cs.some((c) => c.type === 'remove');
    if (significant && !suppressHistory.current) pushHistory({ nodes, edges });
    if (significant) setDirty(true);
    setEdges((es) => applyEdgeChanges(cs, es));
  }, [nodes, edges, pushHistory]);

  const onConnect = useCallback((c: Connection) => {
    if (readOnly) return;
    setEdges((es) => {
      if (c.source === c.target) return es;
      if (es.some((e) => e.source === c.source && e.target === c.target)) return es;
      pushHistory({ nodes, edges: es });
      setDirty(true);
      return addEdge({ ...c, id: `e${Date.now().toString(36)}`, animated: true, data: {}, style: { stroke: '#94a3b8' } }, es);
    });
  }, [readOnly, nodes, pushHistory]);

  const addNode = (type: string) => {
    if (readOnly) return;
    pushHistory({ nodes, edges });
    const taken = new Set(nodes.map((n) => n.id));
    const id = shortId(type.split('_')[0] || 'n', taken);
    const isSticky = type === STICKY_TYPE;
    const def: EngineNodeDef = isSticky
      ? { id, type: STICKY_TYPE, label: '便签', params: {}, stickyText: '在这里写注释…' }
      : { id, type, label: labelOf(type), params: {} };
    setNodes((nds) => [
      ...nds,
      {
        id, type: isSticky ? 'sticky' : 'engine',
        position: { x: 60 + (nds.length % 4) * 60, y: 40 + nds.length * 50 },
        data: { def, schema: schemaByType.get(type) ?? {} },
      },
    ]);
    setSelNode(id); setSelEdge(null); setDirty(true);
  };

  const patchNode = (id: string, patch: Partial<EngineNodeDef>) => {
    if (!suppressHistory.current) pushHistory({ nodes, edges });
    setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, def: { ...n.data.def, ...patch } } } : n)));
    setDirty(true);
  };
  const deleteNode = (id: string) => {
    pushHistory({ nodes, edges });
    setNodes((nds) => nds.filter((n) => n.id !== id));
    setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
    setSelNode(null); setDirty(true);
  };
  const patchEdgeWhen = (id: string, when: string) => {
    if (!suppressHistory.current) pushHistory({ nodes, edges });
    setEdges((es) => es.map((e) => (e.id === id ? { ...e, data: { ...e.data, when }, label: when.trim() ? '⊳ when' : undefined } : e)));
    setDirty(true);
  };
  const deleteEdge = (id: string) => {
    pushHistory({ nodes, edges });
    setEdges((es) => es.filter((e) => e.id !== id));
    setSelEdge(null); setDirty(true);
  };

  // ─── 复制 / 粘贴 ───
  const selectedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = new Set(nodes.filter((n) => n.selected).map((n) => n.id));
    if (selNode) ids.add(selNode);
    selectedIdsRef.current = ids;
  }, [nodes, selNode]);

  const copySelection = useCallback(() => {
    const ids = Array.from(selectedIdsRef.current);
    if (ids.length === 0) return;
    const picked = nodes.filter((n) => ids.includes(n.id));
    const internalEdges = edges.filter((e) => ids.includes(e.source) && ids.includes(e.target));
    const payload = {
      version: 1,
      nodes: picked.map((n) => ({ id: n.id, position: n.position, def: n.data.def })),
      edges: internalEdges.map((e) => ({ id: e.id, source: e.source, target: e.target, when: e.data?.when })),
    };
    try { localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(payload)); } catch {}
    setToast(`已复制 ${picked.length} 个节点`);
  }, [nodes, edges]);

  const pasteFromClipboard = useCallback(() => {
    if (readOnly) return;
    let payload: any = null;
    try { payload = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) || 'null'); } catch {}
    if (!payload || !Array.isArray(payload.nodes) || payload.nodes.length === 0) return;
    pushHistory({ nodes, edges });
    const taken = new Set(nodes.map((n) => n.id));
    const idMap = new Map<string, string>();
    const newNodes: Node<RFData>[] = payload.nodes.map((p: any) => {
      const prefix = (p.def?.type || 'n').split('_')[0];
      const nid = shortId(prefix, taken);
      taken.add(nid);
      idMap.set(p.id, nid);
      const def: EngineNodeDef = { ...p.def, id: nid };
      return {
        id: nid,
        type: def.type === STICKY_TYPE ? 'sticky' : 'engine',
        position: { x: (p.position?.x ?? 0) + 24, y: (p.position?.y ?? 0) + 24 },
        data: { def, schema: schemaByType.get(def.type) ?? {} },
        selected: true,
      };
    });
    const newEdges: Edge[] = (payload.edges ?? [])
      .map((e: any, i: number) => {
        const s = idMap.get(e.source); const t = idMap.get(e.target);
        if (!s || !t) return null;
        return {
          id: `e${Date.now().toString(36)}_${i}`, source: s, target: t,
          label: e.when ? '⊳ when' : undefined, animated: true,
          data: e.when ? { when: e.when } : {}, style: { stroke: '#94a3b8' },
        };
      })
      .filter(Boolean) as Edge[];
    setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), ...newNodes]);
    setEdges((es) => [...es, ...newEdges]);
    setDirty(true);
    setToast(`已粘贴 ${newNodes.length} 个节点`);
  }, [readOnly, nodes, edges, pushHistory, schemaByType]);

  // ─── 键盘快捷键 ───
  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName)) return; // 让输入框正常处理
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
      else if (k === 'c') { e.preventDefault(); copySelection(); }
      else if (k === 'v') { e.preventDefault(); pasteFromClipboard(); }
      else if (k === 'd') { e.preventDefault(); copySelection(); pasteFromClipboard(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [readOnly, undo, redo, copySelection, pasteFromClipboard]);

  // ─── 重新自动布局 ───
  const relayout = useCallback(() => {
    pushHistory({ nodes, edges });
    const def: EngineDefinition = {
      nodes: nodes.map((n) => n.data.def),
      edges: edges.map((e) => ({ from: e.source, to: e.target, when: e.data?.when ? String(e.data.when) : undefined })),
    };
    const newPos = layout(def);
    setNodes((nds) => nds.map((n) => ({ ...n, position: newPos[n.id] ?? n.position })));
    setDirty(true);
    setToast('已重新布局');
  }, [nodes, edges, pushHistory]);

  // ─── 校验汇总 ───
  const validationSummary = useMemo(() => {
    let err = 0; let warn = 0;
    Object.values(issuesByNode ?? {}).forEach((i) => {
      err += (i.errors?.length ?? 0) + (i.missing?.length ?? 0);
      warn += i.warnings?.length ?? 0;
    });
    return { err, warn };
  }, [issuesByNode]);

  const groups = useMemo(() => groupActions(catalog), [catalog]);
  const filteredGroups = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        actions: g.actions.filter((a) => {
          const lbl = labelOf(a.type).toLowerCase();
          return a.type.toLowerCase().includes(q) || lbl.includes(q) || (a.description ?? '').toLowerCase().includes(q);
        }),
      }))
      .filter((g) => g.actions.length > 0);
  }, [groups, paletteQuery]);

  const selectedNode = nodes.find((n) => n.id === selNode);
  const selectedEdge = edges.find((e) => e.id === selEdge);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* 工具栏:校验汇总 / 撤销重做 / 自动布局 / 便签 / dirty 圆点 */}
      <div className="material-card flex shrink-0 flex-wrap items-center gap-2 rounded-[20px] px-4 py-3 text-xs">
        {!readOnly && (
          <>
            <button
              type="button" onClick={undo}
              disabled={past.current.length === 0}
              className="px-2 py-1 rounded border border-cream-400 bg-white hover:border-ink-300 disabled:opacity-40"
              title="撤销 (Ctrl/Cmd+Z)"
            >↶ 撤销</button>
            <button
              type="button" onClick={redo}
              disabled={future.current.length === 0}
              className="px-2 py-1 rounded border border-cream-400 bg-white hover:border-ink-300 disabled:opacity-40"
              title="重做 (Ctrl/Cmd+Shift+Z)"
            >↷ 重做</button>
            <button
              type="button" onClick={relayout}
              className="px-2 py-1 rounded border border-cream-400 bg-white hover:border-ink-300"
              title="按拓扑层重新排布"
            >⤧ 自动布局</button>
            <button
              type="button" onClick={() => addNode(STICKY_TYPE)}
              className="px-2 py-1 rounded border border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100"
              title="加便签"
            >＋ 便签</button>
            <button
              type="button" onClick={copySelection}
              className="px-2 py-1 rounded border border-cream-400 bg-white hover:border-ink-300"
              title="复制选中 (Ctrl/Cmd+C)"
            >复制</button>
            <button
              type="button" onClick={pasteFromClipboard}
              className="px-2 py-1 rounded border border-cream-400 bg-white hover:border-ink-300"
              title="粘贴 (Ctrl/Cmd+V)"
            >粘贴</button>
          </>
        )}
        <div className="flex-1" />
        {(validationSummary.err > 0 || validationSummary.warn > 0) && (
          <span className="inline-flex items-center gap-2">
            {validationSummary.err > 0 && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200">
                ✕ {validationSummary.err} 错误
              </span>
            )}
            {validationSummary.warn > 0 && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                ⚠ {validationSummary.warn} 警告
              </span>
            )}
          </span>
        )}
        {!readOnly && (
          <span
            className="inline-flex items-center gap-1.5 text-[11px] text-ink-500"
            title={dirty ? '尚有未保存更改' : '已保存'}
          >
            <span
              className={`w-2 h-2 rounded-full ${dirty ? 'bg-claude-orange' : 'bg-emerald-500'}`}
              aria-label={dirty ? 'dirty' : 'clean'}
            />
            {dirty ? '未保存' : '已保存'}
          </span>
        )}
      </div>

      <div className="flex flex-1 gap-3 min-h-0">
        {/* 调色板 */}
        {!readOnly && (
          <aside className="material-card flex w-48 shrink-0 flex-col overflow-y-auto rounded-[24px] p-4">
            <div className="text-[10px] uppercase tracking-wider text-ink-400 mb-2">节点目录</div>
            <input
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              placeholder="搜索节点…"
              className="w-full border border-cream-400 rounded px-2 py-1 text-xs mb-2 outline-none focus:border-claude-orange bg-white"
            />
            <div className="flex-1">
              {filteredGroups.length === 0 ? (
                <div className="text-[11px] text-ink-400">无匹配节点</div>
              ) : filteredGroups.map((g) => (
                <div key={g.category.key} className="mb-3">
                  <div className="text-[10px] font-medium mb-1 flex items-center gap-1.5" style={{ color: g.category.color }}>
                    <span className="w-2 h-2 rounded-full" style={{ background: g.category.color }} />
                    {g.category.label}
                  </div>
                  <div className="space-y-1">
                    {g.actions.map((a) => (
                      <button
                        key={a.type}
                        onClick={() => addNode(a.type)}
                        title={a.description}
                        className="w-full text-left text-xs px-2 py-1.5 rounded border border-cream-400 bg-white hover:border-ink-300 transition-colors"
                      >
                        {labelOf(a.type)}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* 画布 */}
        <div className="material-inset relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-[24px]">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => { setSelNode(n.id); setSelEdge(null); setCtxMenu(null); }}
            onNodeContextMenu={(e, n) => {
              if (readOnly) return;
              e.preventDefault();
              setSelNode(n.id); setSelEdge(null);
              setCtxMenu({ x: e.clientX, y: e.clientY, nodeId: n.id });
            }}
            onEdgeClick={(_, e) => { setSelEdge(e.id); setSelNode(null); setCtxMenu(null); }}
            onPaneClick={() => { setSelNode(null); setSelEdge(null); setCtxMenu(null); }}
            multiSelectionKeyCode={['Meta', 'Shift', 'Control']}
            fitView
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} size={1.3} color="var(--canvas-grid)" />
            <Controls showInteractive={false} />
            <MiniMap
              nodeColor={(n) => (n.data as RFData).def.colorOverride || colorOf((n.data as RFData).def.type)}
              pannable zoomable
              position="bottom-right"
              className="!bg-cream-50 !border !border-cream-400 !rounded-md"
              style={{ width: 180, height: 120 }}
            />
          </ReactFlow>

          {/* 右键菜单:标色 / 复制 / 从此节点重跑 / 删除 */}
          {ctxMenu && (
            <div
              role="menu"
              className="fixed z-50 bg-white border border-cream-400 rounded-md shadow-soft py-1 text-xs min-w-[160px]"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              onMouseLeave={() => setCtxMenu(null)}
            >
              <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-ink-400">标色</div>
              <div className="flex gap-1 px-2 pb-1">
                {COLOR_TAGS.map((c) => (
                  <button
                    key={c.value || 'reset'}
                    onClick={() => { patchNode(ctxMenu.nodeId, { colorOverride: c.value || undefined }); setCtxMenu(null); }}
                    title={c.name}
                    className="w-5 h-5 rounded-full border border-cream-400 hover:scale-110 transition-transform"
                    style={{ background: c.value || '#ffffff' }}
                  />
                ))}
              </div>
              <div className="border-t border-cream-400 my-1" />
              <button
                onClick={() => { copySelection(); setCtxMenu(null); }}
                className="w-full text-left px-2 py-1 hover:bg-cream-50"
              >复制 (Ctrl/Cmd+C)</button>
              {onRunFromHere && (
                <button
                  onClick={() => { onRunFromHere(ctxMenu.nodeId); setCtxMenu(null); setToast('已发起从此节点重跑'); }}
                  className="w-full text-left px-2 py-1 hover:bg-cream-50 text-claude-orange"
                >▶ 从此节点重跑</button>
              )}
              <div className="border-t border-cream-400 my-1" />
              <button
                onClick={() => { deleteNode(ctxMenu.nodeId); setCtxMenu(null); }}
                className="w-full text-left px-2 py-1 hover:bg-red-50 text-red-600"
              >删除节点</button>
            </div>
          )}

          {/* 轻量 toast */}
          {toast && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1.5 rounded-full bg-ink-900 text-white text-xs shadow-soft">
              {toast}
            </div>
          )}
        </div>

        {/* 检查器 */}
        <aside className="material-card w-72 shrink-0 overflow-y-auto rounded-[24px] p-4">
          {selectedNode ? (
            <NodeInspector
              key={selectedNode.id}
              node={selectedNode.data.def}
              schema={selectedNode.data.schema}
              issue={selectedNode.data.issue}
              readOnly={readOnly}
              onPatch={(p) => patchNode(selectedNode.id, p)}
              onDelete={() => deleteNode(selectedNode.id)}
              onRunFromHere={onRunFromHere ? () => { onRunFromHere(selectedNode.id); setToast('已发起从此节点重跑'); } : undefined}
            />
          ) : selectedEdge ? (
            <EdgeInspector
              edge={selectedEdge}
              readOnly={readOnly}
              onWhen={(w) => patchEdgeWhen(selectedEdge.id, w)}
              onDelete={() => deleteEdge(selectedEdge.id)}
            />
          ) : (
            <div className="text-xs text-ink-400 leading-relaxed">
              <div className="font-medium text-ink-600 mb-1">编辑提示</div>
              从左侧目录点选节点加入画布;拖动节点右侧圆点连线;点边可设 <span className="font-mono">when</span> 守卫表达式(用于分支/路由分流)。
              <div className="mt-2 text-[11px]">
                快捷键:Ctrl/Cmd+Z 撤销 · Ctrl/Cmd+Shift+Z 重做 · Ctrl/Cmd+C/V 复制粘贴 · 右键节点弹菜单。
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function NodeInspector({ node, schema, issue, readOnly, onPatch, onDelete, onRunFromHere }: {
  node: EngineNodeDef; schema: Record<string, any>; issue?: NodeIssues; readOnly?: boolean;
  onPatch: (p: Partial<EngineNodeDef>) => void; onDelete: () => void;
  onRunFromHere?: () => void;
}) {
  const isSticky = node.type === STICKY_TYPE;
  const cat = isSticky
    ? { color: '#d97706', label: '便签' }
    : CATEGORIES[categoryOf(node.type)];
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] px-1.5 py-0.5 rounded text-white" style={{ background: cat.color }}>{cat.label}</span>
        <div className="flex items-center gap-2">
          {!readOnly && !isSticky && onRunFromHere && (
            <button
              onClick={onRunFromHere}
              className="text-xs text-claude-orange hover:underline"
              title="从此节点开始重新执行(下游节点依次跑)"
            >▶ 从此重跑</button>
          )}
          {!readOnly && <button onClick={onDelete} className="text-xs text-red-500 hover:text-red-700">删除</button>}
        </div>
      </div>
      <div className="text-xs font-mono text-ink-400 mb-2">{node.id} · {node.type}</div>

      {issue && (issue.errors.length > 0 || issue.warnings.length > 0 || (issue.missing?.length ?? 0) > 0) && (
        <div className="mb-3 space-y-1">
          {issue.errors.map((e, i) => <div key={`e${i}`} className="text-[11px] text-red-600 bg-red-50 rounded px-2 py-1">✕ {e}</div>)}
          {(issue.missing ?? []).map((m, i) => <div key={`m${i}`} className="text-[11px] text-red-600 bg-red-50 rounded px-2 py-1">✕ 缺失:{m}</div>)}
          {issue.warnings.map((w, i) => <div key={`w${i}`} className="text-[11px] text-amber-600 bg-amber-50 rounded px-2 py-1">⚠ {w}</div>)}
        </div>
      )}

      {isSticky ? (
        <>
          <label className="text-xs font-medium text-ink-700 block mb-1">便签正文</label>
          <textarea
            rows={6} disabled={readOnly}
            value={node.stickyText ?? ''}
            onChange={(e) => onPatch({ stickyText: e.target.value })}
            placeholder="写下设计意图、TODO、复盘要点…"
            className="w-full border border-ink-200 rounded px-2.5 py-1.5 text-sm outline-none focus:border-claude-orange disabled:bg-cream-100 resize-y"
          />
          <div className="mt-2 text-[10px] text-ink-400">便签不会被工作流执行,仅用于画布注释。</div>
        </>
      ) : (
        <>
          <label className="text-xs font-medium text-ink-700 block mb-1">标签</label>
          <input
            value={node.label ?? ''} disabled={readOnly}
            onChange={(e) => onPatch({ label: e.target.value })}
            className="w-full border border-ink-200 rounded px-2.5 py-1.5 text-sm mb-3 outline-none focus:border-claude-orange disabled:bg-cream-100"
          />

          <fieldset disabled={readOnly} className="space-y-3">
            <NodeParamForm schema={schema} value={node.params ?? {}} onChange={(p) => onPatch({ params: p })} missing={issue?.missing} />
          </fieldset>
        </>
      )}

      {/* 高级 —— 仅可执行节点显示 */}
      {!isSticky && (
        <details className="mt-4">
          <summary className="text-xs text-ink-500 cursor-pointer">高级:重试 / 超时 / 容错</summary>
          <div className="mt-2 space-y-2">
            <div className="flex items-center gap-2">
              <label className="text-xs text-ink-600 w-16">重试次数</label>
              <input type="number" min={0} max={5} value={node.retries ?? 0} disabled={readOnly}
                onChange={(e) => onPatch({ retries: Number(e.target.value) || 0 })}
                className="w-20 border border-ink-200 rounded px-2 py-1 text-sm outline-none focus:border-claude-orange" />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-ink-600 w-16">超时(秒)</label>
              <input type="number" min={1} max={600} value={node.timeoutSec ?? 60} disabled={readOnly}
                onChange={(e) => onPatch({ timeoutSec: Number(e.target.value) || 60 })}
                className="w-20 border border-ink-200 rounded px-2 py-1 text-sm outline-none focus:border-claude-orange" />
            </div>
            <label className="flex items-center gap-2 text-xs text-ink-600">
              <input type="checkbox" checked={Boolean(node.continueOnError)} disabled={readOnly}
                onChange={(e) => onPatch({ continueOnError: e.target.checked })} className="accent-claude-orange" />
              出错继续(不中断整个工作流)
            </label>
          </div>
        </details>
      )}

      {/* 配色覆盖(右键菜单也能改;这里给只读模式下也可见的展示) */}
      {!isSticky && node.colorOverride && (
        <div className="mt-3 flex items-center gap-2 text-[11px] text-ink-500">
          <span className="w-3 h-3 rounded-full border border-cream-400" style={{ background: node.colorOverride }} />
          已自定义配色
          {!readOnly && (
            <button onClick={() => onPatch({ colorOverride: undefined })} className="ml-auto text-ink-400 hover:text-red-500">清除</button>
          )}
        </div>
      )}
    </div>
  );
}

function EdgeInspector({ edge, readOnly, onWhen, onDelete }: { edge: Edge; readOnly?: boolean; onWhen: (w: string) => void; onDelete: () => void }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-ink-100 text-ink-600">连线</span>
        {!readOnly && <button onClick={onDelete} className="text-xs text-red-500 hover:text-red-700">删除</button>}
      </div>
      <div className="text-xs font-mono text-ink-400 mb-3">{edge.source} → {edge.target}</div>
      <label className="text-xs font-medium text-ink-700 block mb-1">when 守卫表达式(可选)</label>
      <div className="text-[11px] text-ink-400 mb-1">仅当表达式为真时这条边生效。例:<span className="font-mono">{`{{n.outputs.branch}} == 'pass'`}</span></div>
      <textarea
        rows={2} disabled={readOnly}
        value={String(edge.data?.when ?? '')}
        onChange={(e) => onWhen(e.target.value)}
        className="w-full border border-ink-200 rounded px-2.5 py-1.5 text-sm font-mono outline-none focus:border-claude-orange disabled:bg-cream-100 resize-y"
      />
    </div>
  );
}

export function EngineBuilder(props: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
