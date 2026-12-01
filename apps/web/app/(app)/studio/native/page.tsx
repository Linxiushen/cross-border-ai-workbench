'use client';

/**
 * Studio v3 —— DAG 风的 AI 图像 pipeline 工作台。
 *
 * 概念:像 /workflows 那种节点-边的 DAG,但每个节点是一次 AI 图像生成,
 * 上游 output → 下游 source,顺序 / 并行执行整图。
 *
 * 布局:
 *   ┌──────────── TopBar(标题 + Run all + 保存 + 重置) ───────────┐
 *   ├──能力库──┬────────── ReactFlow 画布 ────────────┬──Right Tabs──┤
 *   │ 商品 模特│   节点(ImageNode):每个独立 prompt + │ 参数 / 资产 / │
 *   │ 视频 创意│   原图 + run + outputs                 │ 预设 / 变体    │
 *   │ 14 能力可│   连线 = 上游 output→下游 source       │              │
 *   │ 拖到画布 │                                         │              │
 *   └─────────┴───────────────────────────────────────┴──────────────┘
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { Download, FileJson, HardDrive, History, Keyboard, PanelLeft, Play, RotateCcw, SlidersHorizontal, Upload, X } from 'lucide-react';
import { FEATURES, type FeatureCode } from '@linkfox/shared';
import { api, ApiError, request } from '@/lib/api';
import Link from 'next/link';
import { projectsApi, type TaskDetail, type WorkstationArtifact } from '@/lib/workstation-projects-api';
import { canvasArtifactInput, canvasImageJobRequest, readCanvasCheckpoint, readLocalCanvasCheckpoint, selectCanvasArtifact, taskGenerationBlocked, type CanvasCheckpoint, type ImageProviderStatus } from '@/lib/studio/dag-cloud';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import type { UploadedFile } from '@/components/upload/file-uploader';
import { CanvasSkeleton } from '@/components/skeleton';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import {
  DAG_DOCUMENT_MAX_BYTES, dagStorageKey, documentContentKey, makeDagDocument,
  parseDagDocument, restoreDagDocument,
} from '@/lib/studio/dag-document';

import type { Node, Edge } from '@xyflow/react';
import type { ImageNodeData } from '@/components/studio/image-node';

// 类型直接复用 —— types 在编译期擦除,不会把 studio-canvas 拖进 initial chunk
export type StudioNode = Node<ImageNodeData>;
export type StudioEdge = Edge;

// StudioCanvas 把整个 @xyflow/react + image-node 264 行带进来,
// 切到独立 chunk,SSR 关闭(react-flow 依赖 window)。
const StudioCanvas = dynamic(
  () => import('@/components/studio/studio-canvas').then((m) => m.StudioCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 min-w-0">
        <CanvasSkeleton label="加载 Studio 画布…" height={600} />
      </div>
    ),
  },
);

// The upload dialog is closed on entry; load its controls only when opened.
const FileUploader = dynamic(
  () => import('@/components/upload/file-uploader').then((module) => module.FileUploader),
  { loading: () => <p role="status" className="py-8 text-center text-sm text-ink-500">加载上传组件…</p> },
);

const AssetLibrary = dynamic(
  () => import('@/components/studio/asset-library').then((module) => module.AssetLibrary),
  { loading: () => <p role="status" className="py-8 text-center text-sm text-ink-500">加载资产…</p> },
);

// makeImageNode 是个纯数据工厂(没 react-flow 依赖),内联到 page 避免 @xyflow 进 initial。
let _idCounter = 0;
function makeImageNode(opts: {
  featureCode: FeatureCode;
  position: { x: number; y: number };
  preset?: { label?: string; prompt?: string; defaultCount?: number };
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
import {
  runNode, runPipeline, resolveSourceForNode, type RuntimeMap, type NodeRuntime,
  type DagNode, type DagEdge, type ApiAdapter,
} from '@/lib/studio/dag-runtime';
import { RightTabs, type TabKey } from '@/components/studio/right-tabs';
import { VariantGrid, type Variant } from '@/components/studio/variant-grid';
import { PresetGallery, BUILT_IN_PRESETS } from '@/components/studio/preset-gallery';
import { ShortcutHelp, useShortcutHelpToggle } from '@/components/studio/shortcut-help';
import { NodePalette } from '@/components/studio/node-palette';
import { PRESET_BY_ID, type NodePreset } from '@/lib/studio/node-catalog';
import { Chip } from '@/components/ui/primitives';
import type { Asset } from '@/lib/studio/types';

export default function StudioPage() {
  return (
    <Suspense fallback={<div className="p-10 text-ink-400 text-sm">加载工作台…</div>}>
      <StudioPageRoute />
    </Suspense>
  );
}

function StudioPageRoute() {
  const params = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  // A task/version switch must discard old callbacks, timers and async loaders together.
  return <StudioPageInner key={`${params.get('taskId') ?? 'local'}:${params.get('artifactId') ?? 'latest'}:${attempt}`} retryLoad={() => setAttempt((n) => n + 1)} />;
}

function StudioPageInner({ retryLoad }: { retryLoad: () => void }) {
  const urlParams = useSearchParams();
  const initialFeature = (urlParams.get('feature') as FeatureCode) || null;
  const taskId = urlParams.get('taskId');
  const artifactId = taskId ? urlParams.get('artifactId') : null;
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [taskContextError, setTaskContextError] = useState<string | null>(null);
  const [taskContextLoading, setTaskContextLoading] = useState(!!taskId);
  const [sourceWarning, setSourceWarning] = useState<string | null>(null);
  const [provider, setProvider] = useState<ImageProviderStatus | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [cloudArtifact, setCloudArtifact] = useState<WorkstationArtifact | null>(null);
  const [cloudStatus, setCloudStatus] = useState<'idle' | 'saving' | 'saved' | 'conflict' | 'error'>('idle');
  const [cloudError, setCloudError] = useState<string | null>(null);
  const checkpointRef = useRef<CanvasCheckpoint | null>(null);
  const mountedRef = useRef(true);
  // Lock synchronously: multiple controls can submit the same billable node before React paints.
  const operationsRef = useRef(new Map<string | symbol, AbortController>());
  const pipelineKey = useRef(Symbol('pipeline'));
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; for (const controller of operationsRef.current.values()) controller.abort(); }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void request<ImageProviderStatus>('/image/provider', { signal: controller.signal }).then(setProvider).catch((cause) => {
      if (!controller.signal.aborted) setProviderError(friendlyError(cause));
    });
    return () => controller.abort();
  }, []);
  const runBlocked = taskId ? taskContextError ?? taskGenerationBlocked(task, provider) : null;
  const apiAdapter = useMemo<ApiAdapter>(() => ({
    createJob: (input) => {
      if (!mountedRef.current) return Promise.reject(new Error('已离开当前画布，停止提交后续节点'));
      if (taskId && runBlocked) return Promise.reject(new Error(runBlocked));
      if (taskId && provider && !provider.features.includes(input.featureCode)) return Promise.reject(new Error('当前真实图片供应商不支持该节点能力'));
      return api.createJob(canvasImageJobRequest(input, taskId));
    },
    getJob: (jobId) => api.getJob(jobId),
  }), [taskId, runBlocked, provider]);

  // 小屏把左右侧栏移入抽屉,让画布独占可用宽度。
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const closeInspector = useCallback(() => setInspectorOpen(false), []);

  // 从小屏切回桌面时清理抽屉状态和 body 滚动锁定。
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1280px)');
    const closeMobileDrawers = () => {
      if (!desktop.matches) return;
      setPaletteOpen(false);
      setInspectorOpen(false);
    };
    closeMobileDrawers();
    desktop.addEventListener('change', closeMobileDrawers);
    return () => desktop.removeEventListener('change', closeMobileDrawers);
  }, []);

  // ReactFlow 节点 / 边
  const [nodes, setNodes] = useState<StudioNode[]>(() => {
    if (initialFeature && FEATURES.some((f) => f.code === initialFeature)) {
      return [makeImageNode({ featureCode: initialFeature, position: { x: 200, y: 140 } })];
    }
    return [];
  });
  const [edges, setEdges] = useState<StudioEdge[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 上传:挂在哪个节点
  const uploadTargetId = useRef<string | null>(null);
  const [showUploader, setShowUploader] = useState(false);

  // 右栏 tab + 周边状态
  const [tabKey, setTabKey] = useState<TabKey>('props');
  const [variants, setVariants] = useState<Variant[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  useShortcutHelpToggle(setHelpOpen);

  // 全图 run-all 状态
  const [runningAll, setRunningAll] = useState(false);

  // ─── 历史记录 (最近 20 次单节点 / 全图 run) ───────────────────
  type HistoryEntry = {
    id: string;
    label: string;          // featureLabel 或 "Pipeline"
    prompt: string;
    thumbUrl: string;       // 首张产出图
    count: number;          // 这次生成了多少张
    createdAt: number;
    favorited?: boolean;
    nodeId?: string;        // 用于"重新运行"
  };
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const pushHistory = useCallback((entry: Omit<HistoryEntry, 'id' | 'createdAt'>) => {
    setHistory((prev) => [
      { ...entry, id: `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, createdAt: Date.now() },
      ...prev,
    ].slice(0, 20));
  }, []);

  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedId) ?? null, [nodes, selectedId]);
  const nodeBlocked = runningAll ? '整张画布正在执行' : runBlocked;
  const selectedRunBlocked = nodeBlocked ?? (taskContextLoading ? '任务加载中' : taskId && selectedNode && provider && !provider.features.includes(selectedNode.data.featureCode) ? '当前真实图片供应商不支持该节点能力' : null);
  const executionNodes = useMemo(() => nodes.map((node) => ({ ...node, data: { ...node.data, runDisabledReason: nodeBlocked ?? (taskContextLoading ? '任务加载中' : taskId && provider && !provider.features.includes(node.data.featureCode) ? '当前真实图片供应商不支持该节点能力' : undefined) } })), [nodes, nodeBlocked, taskContextLoading, taskId, provider]);

  // 队列摘要(运行中 / 排队中节点数)
  const queueStats = useMemo(() => {
    let running = 0, queued = 0, done = 0, failed = 0;
    for (const n of nodes) {
      const s = n.data.runtime?.status;
      if (s === 'running') running++;
      else if (s === 'queued') queued++;
      else if (s === 'done') done++;
      else if (s === 'failed') failed++;
    }
    return { running, queued, done, failed };
  }, [nodes]);

  const [documentName, setDocumentName] = useState('未命名工程');
  const [documentReady, setDocumentReady] = useState(false);
  const [documentScope, setDocumentScope] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'loading' | 'pending' | 'saved' | 'error' | 'unavailable'>('loading');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const verifiedScopeRef = useRef<string | null>(null);
  const lastSavedContentRef = useRef<string | null>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const documentMenuRef = useRef<HTMLDetailsElement>(null);
  const latestGraphRef = useRef({ nodes, edges, name: documentName });
  latestGraphRef.current = { nodes, edges, name: documentName };
  const canvasBusyRef = useRef(false);
  canvasBusyRef.current = runningAll || queueStats.running + queueStats.queued > 0;
  const initialFeatureRef = useRef(initialFeature);

  // Only load a draft after resolving both the tenant and user; an anonymous
  // fallback key would leak one account's local canvas into another account.
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    void (async () => {
      const identity = await api.me();
      if (!current) return;
      const key = dagStorageKey(identity.tenantId, identity.userId, taskId, artifactId);
      verifiedScopeRef.current = key;
      const saved = window.localStorage.getItem(key);
      const localDocument = saved === null ? null : parseDagDocument(saved);
      const localCheckpoint = taskId && saved ? readLocalCanvasCheckpoint(JSON.parse(saved).cloudCheckpoint, taskId) : null;
      checkpointRef.current = localCheckpoint;
      let cloudDocument: ReturnType<typeof parseDagDocument> | null = null;
      let sourceAssetIds: string[] = [];
      if (taskId) {
        try {
          const detail = await projectsApi.getTask(taskId, controller.signal);
          const selected = selectCanvasArtifact(detail.artifacts, artifactId);
          if (selected) cloudDocument = parseDagDocument(typeof selected.content === 'string' ? selected.content : JSON.stringify(selected.content));
          if (!current) return;
          sourceAssetIds = [...new Set(detail.project.sourceAssetIds)];
          setTask(detail);
          if (!saved && !selected) setDocumentName(`${detail.project.name} · 创作画布`.slice(0, 120));
          let base = selected;
          const checkpoint = readCanvasCheckpoint(localCheckpoint, detail);
          if (saved && checkpoint) base = checkpoint.artifactId ? detail.artifacts.find((item) => item.id === checkpoint.artifactId)! : null;
          // A draft without a verified base must stay conflicted even after refreshing.
          checkpointRef.current = localDocument ? localCheckpoint : { taskId, expectedVersion: detail.version, artifactId: selected?.id ?? null };
          setCloudArtifact(base);
          const newerBase = base && detail.artifacts.some((item) => item.artifactKey === base!.artifactKey && item.version > base!.version);
          if (saved && (!checkpoint || checkpoint.expectedVersion !== detail.version || newerBase)) {
            setCloudStatus('conflict');
            setCloudError('已恢复本机编辑，但云端基线已变化或无法确认。请先导出备份，再加载最新云端；也可明确另存新画布。');
          }
        } catch (cause) {
          if (!current) return;
          setTaskContextError(`任务画布未能加载，云端保存和任务出图已停用：${friendlyError(cause)}`);
          // An empty graph here is a loading failure, never a new draft.
          if (!localDocument) return;
        } finally { if (current) setTaskContextLoading(false); }
      }
      if (!current) return;
      if (localDocument || cloudDocument) {
        const document = localDocument ?? cloudDocument!;
        const restored = restoreDagDocument(document);
        const feature = initialFeatureRef.current;
        if (feature && FEATURES.some((item) => item.code === feature) && !restored.nodes.some((node) => node.data.featureCode === feature)) {
          restored.nodes.push(makeImageNode({ featureCode: feature, position: { x: 200, y: 140 } }));
        }
        setNodes(restored.nodes);
        setEdges(restored.edges);
        setDocumentName(document.name);
        // Force one local checkpoint write, including the cloud revision baseline.
        lastSavedContentRef.current = null;
        const known = new Map<string, Asset>();
        for (const node of restored.nodes) if (node.data.ownSource) {
          const source = node.data.ownSource;
          known.set(source.assetId, { id: source.assetId, name: source.name, cdnUrl: source.cdnUrl, mimeType: source.mimeType, size: { w: 0, h: 0 }, bytes: 0, origin: 'upload', createdAt: Date.now() });
        }
        setAssets([...known.values()]);
      }
      setDocumentScope(key);
      setSaveStatus(saved ? 'saved' : 'pending');
      setDocumentReady(true);

      // The graph and its local checkpoint are usable while optional assets load.
      // Bound parallel lookups and preserve uploads made while they were in flight.
      const remaining = sourceAssetIds.values();
      let missing = 0;
      const loadAssets = async () => {
        for (const id of remaining) {
          if (!current) return;
          try {
            const source = await projectsApi.getAsset(id, controller.signal);
            if (!current || !source.cdnUrl || !source.mimeType.startsWith('image/')) continue;
            const asset: Asset = {
              id: source.id, name: source.filename ?? `商品原图 ${id.slice(0, 8)}`,
              cdnUrl: source.cdnUrl, mimeType: source.mimeType, size: { w: 0, h: 0 },
              bytes: 0, origin: 'upload', createdAt: Date.now(),
            };
            setAssets((items) => items.some((item) => item.id === asset.id) ? items : [...items, asset]);
          } catch {
            if (current) setSourceWarning(`${++missing} 项项目素材暂时无法读取，可继续编辑画布。`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, sourceAssetIds.length) }, loadAssets));
    })().catch((error) => {
      if (!current) return;
      // Preserve malformed or unreadable drafts instead of overwriting them.
      setSaveError(verifiedScopeRef.current ? `本机工程未能恢复，原数据已保留：${friendlyError(error)}` : '账户暂未同步，自动保存未启用。你仍可导出工程文件。');
      setSaveStatus('unavailable');
      if (taskId) { setTaskContextError('任务或本机工程未能安全恢复，请导出保留当前内容并重新加载。'); setTaskContextLoading(false); }
      setDocumentReady(true);
    });
    return () => { current = false; controller.abort(); };
  }, [taskId, artifactId]);

  const saveLatestDocument = useCallback((updateStatus = true) => {
    if (!documentScope) return;
    try {
      const graph = latestGraphRef.current;
      const document = makeDagDocument(graph.nodes, graph.edges, graph.name.trim() || '未命名工程');
      const content = documentContentKey(document);
      if (lastSavedContentRef.current !== content) {
        window.localStorage.setItem(documentScope, JSON.stringify({ ...document, ...(checkpointRef.current ? { cloudCheckpoint: checkpointRef.current } : {}) }));
        lastSavedContentRef.current = content;
      }
      if (updateStatus) { setSaveStatus('saved'); setSaveError(null); }
    } catch (error) {
      if (updateStatus) { setSaveStatus('error'); setSaveError(`本机保存失败：${friendlyError(error)}。可先导出工程。`); }
    }
  }, [documentScope]);

  const saveCloudDocument = useCallback(async (asNew = false) => {
    if (!taskId || !task || taskContextLoading || taskContextError || cloudStatus === 'saving') return;
    if (canvasBusyRef.current || task.status === 'running' || importing) { toast.info('请等待当前执行完成后保存云端画布'); return; }
    if (cloudStatus === 'conflict' && !asNew) { toast.info('云端版本已变化，本机内容已保留。请加载最新云端或明确另存新画布。'); return; }
    if (asNew && !(await confirmDialog({ title: '另存为新的云端画布？', body: '保留当前本机编辑并创建独立产物，不覆盖现有画布版本；新产物需要重新审核。', confirmText: '另存新画布' }))) return;
    if (!mountedRef.current || canvasBusyRef.current) return;
    setCloudStatus('saving');
    setCloudError(null);
    try {
      const graph = latestGraphRef.current;
      if (graph.nodes.some((node) => node.data.ownSource && /^(data:|blob:)/i.test(node.data.ownSource.cdnUrl))) throw new Error('画布包含临时参考图，请先通过上传器上传到当前账号再保存云端');
      const document = makeDagDocument(graph.nodes, graph.edges, graph.name.trim() || '未命名工程');
      // A new independent artifact uses fresh task metadata but never replaces the local graph.
      const context = asNew ? await projectsApi.getTask(taskId) : task;
      const expectedVersion = asNew ? context.version : checkpointRef.current?.expectedVersion ?? context.version;
      const result = await projectsApi.saveArtifact(taskId, canvasArtifactInput(document, context, asNew ? null : cloudArtifact, expectedVersion));
      if (!mountedRef.current) return;
      checkpointRef.current = { taskId, expectedVersion: expectedVersion + 1, artifactId: result.id };
      setCloudArtifact(result);
      setTask({ ...context, version: expectedVersion + 1, artifacts: [...context.artifacts, result] });
      setCloudStatus('saved');
      lastSavedContentRef.current = null;
      saveLatestDocument();
      toast.success(`画布 v${result.version} 已存入交付任务，等待审核`);
    } catch (cause) {
      if (!mountedRef.current) return;
      if (cause instanceof ApiError && cause.status === 409) {
        setCloudStatus('conflict');
        setCloudError('云端任务或画布已更新。当前本机编辑完整保留，请导出备份后加载最新云端；也可另存新画布。');
      } else {
        setCloudStatus('error');
        setCloudError(`云端保存失败，本机内容已保留：${friendlyError(cause)}`);
        if (cause instanceof ApiError && [403, 404].includes(cause.status)) setTaskContextError('当前账号无法访问此任务，云端保存和任务出图已停用');
      }
    }
  }, [taskId, task, taskContextLoading, taskContextError, cloudStatus, cloudArtifact, importing, saveLatestDocument]);

  const reloadCloudDocument = useCallback(async () => {
    if (!taskId || canvasBusyRef.current || importing || cloudStatus === 'saving') return;
    if (!(await confirmDialog({ title: '加载最新云端画布？', body: '将替换当前本机画布。未保存至云端的编辑不会合并，请先导出工程备份。', confirmText: '加载云端版本' }))) return;
    setTaskContextLoading(true);
    try {
      const detail = await projectsApi.getTask(taskId);
      const group = cloudArtifact ? detail.artifacts.filter((item) => item.artifactKey === cloudArtifact.artifactKey) : detail.artifacts;
      const selected = selectCanvasArtifact(group);
      if (!selected) throw new Error('此任务尚无可加载的云端画布，当前本机编辑未更改');
      const document = parseDagDocument(typeof selected.content === 'string' ? selected.content : JSON.stringify(selected.content));
      const restored = restoreDagDocument(document);
      if (!mountedRef.current || canvasBusyRef.current) return;
      checkpointRef.current = { taskId, expectedVersion: detail.version, artifactId: selected.id };
      setTask(detail); setCloudArtifact(selected); setTaskContextError(null); setCloudStatus('saved'); setCloudError(null);
      setNodes(restored.nodes); setEdges(restored.edges); setDocumentName(document.name); setSelectedId(null); setVariants([]); setHistory([]);
      lastSavedContentRef.current = null;
      toast.success(`已加载云端画布 v${selected.version}`);
    } catch (cause) {
      if (mountedRef.current) setCloudError(`加载失败，当前本机编辑未更改：${friendlyError(cause)}`);
    } finally { if (mountedRef.current) setTaskContextLoading(false); }
  }, [taskId, cloudArtifact, importing, cloudStatus]);

  useEffect(() => {
    if (!documentReady || !documentScope) return;
    setSaveStatus('pending');
    const timer = window.setTimeout(() => saveLatestDocument(), 450);
    return () => window.clearTimeout(timer);
  }, [nodes, edges, documentName, documentReady, documentScope, saveLatestDocument]);

  useEffect(() => {
    if (!documentScope) return;
    const flush = () => saveLatestDocument(false);
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, [documentScope, saveLatestDocument]);

  // ─── 节点回调(注入到 ImageNode data) ─────────────────────
  const patchNode = useCallback((id: string, patch: Partial<ImageNodeData>) => {
    if (!mountedRef.current) return;
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  }, []);
  const deleteNode = useCallback((id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    setSelectedId((s) => (s === id ? null : s));
  }, []);

  // ─── 单节点 run ───────────────────────────────────────────
  const runOneNode = useCallback(async (id: string) => {
    if (importing || operationsRef.current.has(id) || operationsRef.current.has(pipelineKey.current)) return;
    if (runBlocked || taskContextLoading) { toast.info(runBlocked ?? '任务加载中，暂不能运行'); return; }
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    // 把当前 node 转 DagNode
    const dagNode: DagNode = {
      id,
      featureCode: node.data.featureCode,
      prompt: node.data.prompt,
      ownSource: node.data.ownSource,
      count: node.data.count,
      position: node.position,
    };
    // 解析 source
    const dagEdges: DagEdge[] = edges.map((e) => ({ source: e.source, target: e.target }));
    const runtimeMap: RuntimeMap = new Map();
    for (const n of nodes) if (n.data.runtime) runtimeMap.set(n.id, n.data.runtime);
    const src = resolveSourceForNode(dagNode, dagEdges, runtimeMap);

    // 校验:需要 source 但没有
    const meta = FEATURES.find((f) => f.code === node.data.featureCode);
    if (meta?.acceptsSource && !src) {
      toast.error('此节点需要原图,先上传或连接上游节点');
      return;
    }

    // 跑 + 进度回调写回 node data
    patchNode(id, { runtime: { status: 'queued', startedAt: Date.now() } });
    const controller = new AbortController();
    operationsRef.current.set(id, controller);
    try {
      const rt = await runNode(dagNode, src, apiAdapter, {
        signal: controller.signal,
        onProgress: (_id, r) => patchNode(id, { runtime: r }),
      });
      if (!mountedRef.current) return;
      patchNode(id, { runtime: rt });

      if (rt.status === 'done' && rt.outputs && rt.outputs.length > 0) {
        // 推入 variants + assets
        const fresh: Variant[] = rt.outputs.map((o) => ({ id: o.id, url: o.url, mimeType: o.mimeType, jobId: rt.jobId }));
        setVariants((prev) => [...fresh, ...prev].slice(0, 30));
        // 写入 history
        pushHistory({
          label: node.data.featureLabel,
          prompt: node.data.prompt || '(默认 prompt)',
          thumbUrl: fresh[0].url,
          count: fresh.length,
          nodeId: id,
        });
        setAssets((prev) => {
          const more: Asset[] = fresh.map((v) => ({
            id: v.id,
            name: `${node.data.featureLabel}_${v.id.slice(0, 6)}`,
            cdnUrl: v.url,
            mimeType: v.mimeType,
            size: { w: 0, h: 0 },
            bytes: 0,
            origin: 'generated' as const,
            tags: [node.data.featureLabel],
            createdAt: Date.now(),
          }));
          return [...more, ...prev];
        });
        toast.success(`「${node.data.featureLabel}」生成了 ${fresh.length} 张`);
      } else if (rt.status === 'failed') {
        toast.error(rt.error ?? '生成失败');
      }
    } catch (e: any) {
      toast.error(friendlyError(e));
      patchNode(id, { runtime: { status: 'failed', error: e?.message ?? '失败' } });
    } finally { operationsRef.current.delete(id); }
  }, [nodes, edges, patchNode, pushHistory, importing, runBlocked, taskContextLoading, apiAdapter]);

  // ─── Run-all:整图按拓扑执行 ───────────────────────────────
  const runAll = useCallback(async () => {
    if (importing || operationsRef.current.size > 0) return;
    if (runBlocked || taskContextLoading) { toast.info(runBlocked ?? '任务加载中，暂不能运行'); return; }
    if (taskId && provider && nodes.some((node) => !provider.features.includes(node.data.featureCode))) { toast.info('画布包含当前真实供应商不支持的能力，请调整节点或供应商后再运行'); return; }
    if (nodes.length === 0) {
      toast.error('画布上还没有节点');
      return;
    }
    setRunningAll(true);
    const dagNodes: DagNode[] = nodes.map((n) => ({
      id: n.id,
      featureCode: n.data.featureCode,
      prompt: n.data.prompt,
      ownSource: n.data.ownSource,
      count: n.data.count,
      position: n.position,
    }));
    const dagEdges: DagEdge[] = edges.map((e) => ({ source: e.source, target: e.target }));
    const controller = new AbortController();
    operationsRef.current.set(pipelineKey.current, controller);
    try {
      const result = await runPipeline(dagNodes, dagEdges, apiAdapter, {
        signal: controller.signal,
        onProgress: (id, rt) => patchNode(id, { runtime: rt }),
        concurrency: 2,
      });
      if (!mountedRef.current) return;
      if (result.cycle) {
        toast.error('画布有环,无法执行');
      } else if (result.failed > 0) {
        toast.error(`完成,但 ${result.failed} 个节点失败`);
      } else {
        toast.success(`Pipeline 执行成功 · ${(result.totalMs / 1000).toFixed(1)}s`);
      }
      // 收集全部 outputs 到 variants
      const all: Variant[] = [];
      for (const [nodeId, rt] of result.runtimes.entries()) {
        if (rt.status === 'done' && rt.outputs) {
          for (const o of rt.outputs) all.push({ id: o.id, url: o.url, mimeType: o.mimeType, jobId: rt.jobId });
        }
      }
      if (all.length > 0) {
        setVariants((prev) => [...all, ...prev].slice(0, 30));
        setTabKey('variants');
        pushHistory({
          label: 'Pipeline',
          prompt: `${dagNodes.length} 个节点 · ${(result.totalMs / 1000).toFixed(1)}s`,
          thumbUrl: all[0].url,
          count: all.length,
        });
      }
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally {
      operationsRef.current.delete(pipelineKey.current);
      if (mountedRef.current) setRunningAll(false);
    }
  }, [nodes, edges, patchNode, pushHistory, importing, runBlocked, taskContextLoading, apiAdapter, taskId, provider]);

  // ─── 拖入能力 → 加节点(支持 preset id 携带预填 prompt) ─────
  const onDropFeature = useCallback((
    info: { presetId?: string; featureCode: FeatureCode },
    pos: { x: number; y: number },
  ) => {
    const preset = info.presetId ? PRESET_BY_ID.get(info.presetId) : undefined;
    const n = makeImageNode({
      featureCode: info.featureCode,
      position: pos,
      preset: preset ? { label: preset.label, prompt: preset.prompt, defaultCount: preset.defaultCount } : undefined,
    });
    setNodes((prev) => [...prev, n]);
    setSelectedId(n.id);
    toast.success(`已添加「${n.data.featureLabel}」节点`);
  }, []);

  // ─── 点击 palette preset → 直接加节点(画布中央) ────────────
  const onPalettePick = useCallback((preset: NodePreset) => {
    const n = makeImageNode({
      featureCode: preset.featureCode,
      position: { x: 240 + Math.random() * 120, y: 160 + Math.random() * 80 },
      preset: { label: preset.label, prompt: preset.prompt, defaultCount: preset.defaultCount },
    });
    setNodes((prev) => [...prev, n]);
    setSelectedId(n.id);
    toast.success(`已添加「${preset.label}」节点`);
  }, []);

  // ─── 上传(为某个节点) ────────────────────────────────────
  const onNodeUploadClick = useCallback((id: string) => {
    uploadTargetId.current = id;
    setShowUploader(true);
  }, []);
  const onUploaderResult = useCallback((file: UploadedFile) => {
    const id = uploadTargetId.current;
    if (!id) return;
    patchNode(id, { ownSource: { assetId: file.assetId, cdnUrl: file.cdnUrl, mimeType: file.mimeType, name: file.name } });
    // 同时加入 assets 库
    setAssets((prev) => prev.some((a) => a.cdnUrl === file.cdnUrl) ? prev : [
      { id: file.assetId, name: file.name, cdnUrl: file.cdnUrl, mimeType: file.mimeType, size: { w: 0, h: 0 }, bytes: 0, origin: 'upload' as const, createdAt: Date.now() },
      ...prev,
    ]);
    setShowUploader(false);
    uploadTargetId.current = null;
    toast.success('已上传');
  }, [patchNode]);

  // ─── 重置画布 ─────────────────────────────────────────────
  const reset = useCallback(async () => {
    if (canvasBusyRef.current || importing) { toast.info('请等待当前任务完成后再新建工程'); return; }
    if ((nodes.length > 0 || verifiedScopeRef.current && !documentScope) && !(await confirmDialog({ title: '新建空白工程？', body: '当前本机草稿会被替换。需要保留时，请先导出工程。', confirmText: '新建工程' }))) return;
    if (canvasBusyRef.current) return;
    setNodes([]);
    setEdges([]);
    setSelectedId(null);
    setVariants([]);
    setAssets([]);
    setHistory([]);
    setDocumentName('未命名工程');
    setDocumentScope(verifiedScopeRef.current);
    lastSavedContentRef.current = null;
    setSaveError(verifiedScopeRef.current ? null : '账户暂未同步，自动保存未启用。你仍可导出工程文件。');
  }, [nodes.length, documentScope, importing]);

  // ─── 历史抽屉 / 复制 API ──────────────────────────────────
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'favorites'>('all');
  const filteredHistory = useMemo(
    () => historyFilter === 'favorites' ? history.filter((h) => h.favorited) : history,
    [history, historyFilter],
  );
  const copyAsApi = useCallback(async () => {
    if (!selectedNode) {
      toast.error('先选中一个节点');
      return;
    }
    const d = selectedNode.data;
    const payload = {
      ...(taskId ? { taskId } : {}),
      featureCode: d.featureCode,
      count: d.count,
      inputs: {
        prompt: d.prompt,
        negativePrompt: (d as any).negativePrompt ?? undefined,
        count: d.count,
        aspectRatio: (d as any).aspectRatio ?? '1:1',
        stylePreset: (d as any).stylePreset ?? undefined,
        sourceImageUrls: d.ownSource ? [d.ownSource.cdnUrl] : undefined,
      },
    };
    const snippet = `curl -X POST ${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/v1/image/jobs \\
  -H 'Authorization: Bearer $NEPTUNE_API_KEY' \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify(payload)}'`;
    try {
      await navigator.clipboard.writeText(snippet);
      toast.success('已复制 cURL 调用片段');
    } catch {
      toast.error('剪贴板不可用');
    }
  }, [selectedNode, taskId]);

  const exportDocument = useCallback(() => {
    documentMenuRef.current?.removeAttribute('open');
    try {
      const graph = latestGraphRef.current;
      const document = makeDagDocument(graph.nodes, graph.edges, graph.name.trim() || '未命名工程');
      const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' });
      if (blob.size > DAG_DOCUMENT_MAX_BYTES) throw new Error('工程文件超过 2 MB 限制');
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = `${document.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80)}.studio.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const localSources = graph.nodes.some((node) => node.data.ownSource?.cdnUrl.startsWith('data:') || node.data.ownSource?.cdnUrl.startsWith('blob:'));
      toast.success(localSources ? '工程已导出；临时参考图需要重新上传' : '工程已导出');
    } catch (error) { toast.error(friendlyError(error)); }
  }, []);

  const importDocument = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (canvasBusyRef.current) { toast.info('请等待当前任务完成后再导入工程'); return; }
    if (file.size > DAG_DOCUMENT_MAX_BYTES) { toast.error('工程文件超过 2 MB 限制'); return; }
    setImporting(true);
    try {
      const document = parseDagDocument(await file.text());
      if (canvasBusyRef.current) { toast.info('请等待当前任务完成后再导入工程'); return; }
      if (latestGraphRef.current.nodes.length > 0 && !(await confirmDialog({ title: `打开「${document.name}」？`, body: '导入会替换当前画布。需要保留当前工程时，请先取消并导出。', confirmText: '打开工程' }))) return;
      if (canvasBusyRef.current) return;
      const restored = restoreDagDocument(document);
      setNodes(restored.nodes);
      setEdges(restored.edges);
      setDocumentName(document.name);
      setSelectedId(null);
      setVariants([]);
      setHistory([]);
      const sources = new Map<string, Asset>();
      for (const node of restored.nodes) {
        const source = node.data.ownSource;
        if (source) sources.set(source.assetId, { id: source.assetId, name: source.name, cdnUrl: source.cdnUrl, mimeType: source.mimeType, size: { w: 0, h: 0 }, bytes: 0, origin: 'upload', createdAt: Date.now() });
      }
      setAssets([...sources.values()]);
      setDocumentScope(verifiedScopeRef.current);
      lastSavedContentRef.current = null;
      setSaveStatus(verifiedScopeRef.current ? 'pending' : 'unavailable');
      setSaveError(verifiedScopeRef.current ? null : '账户暂未同步，自动保存未启用。你仍可导出工程文件。');
      toast.success(`已打开工程 · ${restored.nodes.length} 个节点`);
    } catch (error) { toast.error(friendlyError(error)); }
    finally { setImporting(false); }
  }, []);

  const renderRightTabs = () => (
    <RightTabs
      value={tabKey}
      onChange={setTabKey}
      badges={{
        variants: variants.length > 0 ? variants.length : undefined,
        assets: assets.length > 0 ? assets.length : undefined,
      }}
      panels={{
        props: <NodePropsPanel node={selectedNode} requireUpload={!!taskId} runDisabledReason={selectedRunBlocked} onChange={(patch) => selectedNode && patchNode(selectedNode.id, patch)} onRun={() => selectedNode && runOneNode(selectedNode.id)} onCopyApi={copyAsApi} onPreview={setPreviewUrl} onUploadClick={() => selectedNode && onNodeUploadClick(selectedNode.id)} />,
        variants: variants.length === 0 ? undefined : (
          <VariantGrid
            variants={variants}
            onFavorite={(v) => setVariants((prev) => prev.map((x) => x.id === v.id ? { ...x, favorited: !x.favorited } : x))}
            onMarkBest={(v) => setVariants((prev) => prev.map((x) => x.id === v.id ? { ...x, best: !x.best } : { ...x, best: false }))}
            onDownload={(v) => { const a = document.createElement('a'); a.href = v.url; a.download = `variant_${v.id}`; a.target = '_blank'; a.click(); }}
            onDelete={(v) => setVariants((prev) => prev.filter((x) => x.id !== v.id))}
          />
        ),
        assets: (
          <AssetLibrary
            assets={assets}
            onPick={(a) => {
              // 默认丢给当前选中节点;若无选中,创建新 placeholder 提示
              if (selectedNode && selectedNode.data.acceptsSource) {
                patchNode(selectedNode.id, { ownSource: { assetId: a.id, cdnUrl: a.cdnUrl, mimeType: a.mimeType, name: a.name } });
                toast.success(`已设为「${selectedNode.data.featureLabel}」的原图`);
              } else {
                toast.error('先选中一个可接受原图的节点');
              }
            }}
            onDelete={(a) => setAssets((prev) => prev.filter((x) => x.id !== a.id))}
            onRename={(a, name) => setAssets((prev) => prev.map((x) => x.id === a.id ? { ...x, name } : x))}
          />
        ),
        presets: (
          <PresetGallery
            presets={BUILT_IN_PRESETS}
            onApply={(p) => {
              if (!selectedNode) {
                toast.error('先选中一个节点');
                return;
              }
              patchNode(selectedNode.id, { prompt: p.prompt });
              toast.success(`已把「${p.name}」的 prompt 应用到该节点`);
              setTabKey('props');
            }}
          />
        ),
      }}
    />
  );

  if (!documentReady) {
    if (taskContextError) return <main className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center">
      <p role="alert" className="text-sm text-ink-700">{taskContextError}</p>
      <button type="button" onClick={retryLoad} className="rounded-md bg-ink-900 px-4 py-2 text-sm text-cream-50">重新加载任务画布</button>
    </main>;
    return <main className="flex h-full min-h-0 items-center justify-center bg-cream-100 p-6 text-sm text-ink-500" role="status">正在恢复当前账户的本机工程…</main>;
  }

  return (
    <main className="relative flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-cream-100 p-2 sm:p-3">
      <input ref={documentInputRef} type="file" accept=".json,application/json" aria-label="导入 Studio 工程" onChange={(event) => void importDocument(event)} className="hidden" />
      {/* TopBar */}
      <header className="material-card flex h-14 shrink-0 items-center justify-between gap-2 rounded-[20px] px-3 sm:px-5">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="inline-flex shrink-0 items-center gap-2 text-sm font-semibold text-ink-900">
            <span className="tone-lavender inline-flex h-7 w-7 items-center justify-center rounded-xl text-sm" aria-hidden>✦</span>
            Studio
          </div>
          <div className="hidden sm:block h-4 w-px bg-cream-400" />
          <input aria-label="工程名称" value={documentName} onChange={(event) => setDocumentName(event.target.value)} maxLength={120} className="hidden h-8 w-36 min-w-0 rounded-full border border-transparent bg-transparent px-3 text-sm font-medium text-ink-900 hover:border-cream-400 focus:border-claude-500 focus:outline-none sm:block lg:w-44" />
          <Chip tone="neutral" className="hidden md:inline-flex">DAG</Chip>
        </div>
        <div className="flex items-center gap-0.5 sm:gap-1 md:gap-2 shrink-0">
          <details ref={documentMenuRef} className="group relative">
            <summary className="inline-flex h-8 min-w-8 cursor-pointer list-none items-center justify-center gap-1.5 rounded-md px-2 text-[11px] text-ink-600 hover:bg-cream-200 focus-visible:outline-none focus-visible:shadow-ringClaude" aria-label="工程文件" title="工程文件"><FileJson size={15} aria-hidden /><span className="hidden md:inline">工程</span></summary>
            <div className="absolute right-0 top-10 z-40 w-52 rounded-lg border border-cream-400 bg-white p-1.5 shadow-card">
              <button type="button" onClick={exportDocument} className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-ink-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude"><Download size={14} aria-hidden />导出工程 JSON</button>
              <button type="button" disabled={runningAll || queueStats.running + queueStats.queued > 0 || importing} onClick={() => { documentMenuRef.current?.removeAttribute('open'); documentInputRef.current?.click(); }} className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-ink-700 hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude disabled:cursor-not-allowed disabled:opacity-40"><Upload size={14} aria-hidden />{importing ? '正在导入…' : '导入工程 JSON'}</button>
              <p className="border-t border-cream-300 px-2 pb-1 pt-2 text-[10px] leading-4 text-ink-400">保存节点、参数与连线。运行状态及临时参考图不包含在工程中。</p>
            </div>
          </details>
          <button
            type="button"
            onClick={() => {
              setInspectorOpen(false);
              setPaletteOpen((open) => !open);
            }}
            className={`xl:hidden inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:shadow-ringClaude ${
              paletteOpen
                ? 'bg-cream-300/80 text-ink-900'
                : 'text-ink-500 hover:bg-cream-200/60 hover:text-ink-900'
            }`}
            aria-label="打开能力库"
            aria-haspopup="dialog"
            aria-expanded={paletteOpen}
            aria-controls="studio-palette-drawer"
            title="能力库"
          >
            <PanelLeft size={15} strokeWidth={1.8} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => {
              setPaletteOpen(false);
              setInspectorOpen((open) => !open);
            }}
            className={`xl:hidden inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:shadow-ringClaude ${
              inspectorOpen
                ? 'bg-cream-300/80 text-ink-900'
                : 'text-ink-500 hover:bg-cream-200/60 hover:text-ink-900'
            }`}
            aria-label="打开参数面板"
            aria-haspopup="dialog"
            aria-expanded={inspectorOpen}
            aria-controls="studio-inspector-drawer"
            title="参数与资产"
          >
            <SlidersHorizontal size={15} strokeWidth={1.8} aria-hidden />
          </button>
          {/* 队列摘要 chip:有节点排队 / 运行时显示进度 */}
          {(queueStats.running + queueStats.queued > 0) && (
            <div
              className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-claude-50 border border-claude-200 text-[11px] text-claude-700"
              title={`运行中 ${queueStats.running} · 排队 ${queueStats.queued} · 完成 ${queueStats.done} · 失败 ${queueStats.failed}`}
            >
              <span className="relative inline-flex w-2 h-2">
                <span className="absolute inset-0 rounded-full bg-claude-orange animate-ping opacity-60" />
                <span className="relative w-2 h-2 rounded-full bg-claude-orange" />
              </span>
              <span className="tabular-nums">
                {queueStats.running}/{queueStats.running + queueStats.queued}
              </span>
              <span className="text-claude-500">队列</span>
            </div>
          )}
          <button
            onClick={() => setHistoryOpen((v) => !v)}
            className={`relative inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:shadow-ringClaude ${
              historyOpen
                ? 'bg-cream-300/80 text-ink-900'
                : 'text-ink-500 hover:text-ink-900 hover:bg-cream-200/60'
            }`}
            title="历史"
            aria-label="打开历史记录"
          >
            <History size={14} strokeWidth={1.8} aria-hidden />
            <span className="hidden md:inline">历史</span>
            {history.length > 0 && (
              <span className="hidden md:inline tabular-nums text-claude-orange">{history.length}</span>
            )}
          </button>
          <button
            onClick={() => setHelpOpen(true)}
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded px-2 text-[11px] text-ink-500 transition-colors hover:bg-cream-200/60 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
            title="快捷键 (?)"
            aria-label="打开快捷键帮助"
          >
            <Keyboard size={14} strokeWidth={1.8} aria-hidden />
            <span className="hidden md:inline">快捷键</span>
          </button>
          <button
            onClick={reset}
            disabled={runningAll || queueStats.running + queueStats.queued > 0 || importing}
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-ink-600 transition-colors hover:bg-cream-200/60 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
            title="重置画布"
            aria-label="重置画布"
          >
            <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
            <span className="hidden md:inline">重置</span>
          </button>
          <button
            onClick={runAll}
            disabled={runningAll || queueStats.running + queueStats.queued > 0 || nodes.length === 0 || importing || !!runBlocked || taskContextLoading}
            className="group inline-flex h-9 min-w-9 items-center justify-center gap-1.5 px-3 md:px-4 rounded-full text-xs font-medium
                       bg-ink-900 text-cream-50 shadow-soft
                       hover:bg-ink-800 hover:shadow-lift hover:-translate-y-[1px]
                       active:translate-y-0
                       disabled:bg-ink-300 disabled:shadow-none disabled:hover:translate-y-0 disabled:cursor-not-allowed
                       transition-all duration-150"
            aria-label={runningAll ? 'Pipeline 执行中' : '运行 Pipeline'}
            title={runningAll ? 'Pipeline 执行中' : '运行 Pipeline'}
          >
            {runningAll ? (
              <>
                <svg className="animate-spin" width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                  <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                </svg>
                <span className="hidden md:inline">Pipeline 执行中…</span>
              </>
            ) : (
              <>
                <Play size={13} strokeWidth={2} fill="currentColor" aria-hidden />
                <span className="hidden md:inline">运行 Pipeline</span>
              </>
            )}
          </button>
        </div>
      </header>

      {taskId && <section className="material-card shrink-0 rounded-xl border border-cream-300 px-3 py-2 text-xs space-y-2" aria-label="画布交付任务">
        <div className="flex flex-wrap items-center gap-2"><span className="font-medium text-ink-900">{taskContextLoading ? '正在同步交付任务…' : task ? `${task.project.name} / ${task.title}` : '任务不可用'}</span>{cloudArtifact && <span className="text-ink-500">画布 v{cloudArtifact.version} · {cloudArtifact.reviewStatus === 'approved' ? '已审核' : '待审核 / 待修改'}</span>}<Link href={`/workstation/tasks/${encodeURIComponent(taskId)}`} className="ml-auto underline text-ink-600">返回交付任务</Link></div>
        <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={!task || taskContextLoading || !!taskContextError || task.status === 'running' || canvasBusyRef.current || importing || cloudStatus === 'saving' || cloudStatus === 'conflict'} onClick={() => void saveCloudDocument()} className="rounded-md bg-ink-900 text-cream-50 px-3 py-1.5 disabled:opacity-40">{cloudStatus === 'saving' ? '保存云端版本中…' : '保存到交付任务'}</button><button type="button" disabled={taskContextLoading || canvasBusyRef.current || importing || cloudStatus === 'saving'} onClick={() => void reloadCloudDocument()} className="rounded-md border border-cream-400 px-3 py-1.5 disabled:opacity-40">加载最新云端</button>{cloudStatus === 'conflict' && <button type="button" disabled={!task || !!taskContextError || taskContextLoading || task.status === 'running' || canvasBusyRef.current || importing} onClick={() => void saveCloudDocument(true)} className="rounded-md border border-cream-400 px-3 py-1.5 disabled:opacity-40">另存新画布</button>}<span className="text-ink-500">{cloudStatus === 'saved' ? `已存云端 v${cloudArtifact?.version ?? ''}；后续编辑仍需另存版本` : '云端保存产生新版本；不会自动通过审核'}</span></div>
        {(taskContextError || cloudError || runBlocked) && <p role="status" className="text-amber-800 leading-5 break-words">{taskContextError ?? cloudError ?? runBlocked}</p>}
        {sourceWarning && <p role="status" className="text-amber-800">{sourceWarning}</p>}
        {!runBlocked && task?.status === 'running' && <p className="text-amber-800">Agent 任务执行中，暂不能修改云端产物；本机编辑仍会保存。</p>}
      </section>}

      <div className="flex min-h-6 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 text-[10px] text-ink-500 sm:px-3" role="status" aria-live="polite">
        <HardDrive size={12} className="shrink-0 text-ink-400" aria-hidden />
        <span className={saveStatus === 'error' || saveStatus === 'unavailable' ? 'text-amber-700' : 'text-ink-500'}>{saveStatus === 'saved' ? '已保存到本机' : saveStatus === 'pending' ? '正在保存…' : saveStatus === 'error' ? '本机保存失败' : '自动保存未启用'}</span>
        <span className="hidden text-ink-300 sm:inline" aria-hidden>·</span><span className="hidden sm:inline">仅此账号、此浏览器可恢复</span>
        {provider && <span className={provider.demo ? 'text-amber-700' : 'text-ink-500'}>· 图片服务：{provider.provider}{provider.demo ? '（演示占位图，不作为任务真实产物）' : provider.configured ? '（真实接口；手动运行后按数量计费）' : '（尚未配置）'}</span>}
        {providerError && <span className="text-amber-700">图片服务状态加载失败：{providerError}</span>}
        {saveError && <span className="w-full break-words leading-4 text-amber-700">{saveError}</span>}
        {saveStatus === 'error' && documentScope && <button type="button" onClick={() => saveLatestDocument()} className="min-h-6 rounded px-1 text-xs text-ink-700 underline focus-visible:outline-none focus-visible:shadow-ringClaude">重试保存</button>}
      </div>

      {/* 主区域:左能力库 + DAG 画布 + 右 tabs */}
      <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-hidden">
        {/* 左:50+ Coze 风预设(node-palette 自带搜索 + 7 分类 + tooltip) */}
        <div className="hidden h-full shrink-0 xl:flex">
          <NodePalette onPick={onPalettePick} />
        </div>

        {/* 中:DAG 画布 */}
        <div className="material-inset flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[24px]">
          <StudioCanvas
            nodes={executionNodes}
            edges={edges}
            onNodes={setNodes}
            onEdges={setEdges}
            selectedNodeId={selectedId}
            onSelect={setSelectedId}
            onDropFeature={onDropFeature}
            onNodeChange={patchNode}
            onNodeRun={runOneNode}
            onNodeDelete={deleteNode}
            onNodeUploadClick={onNodeUploadClick}
            onPreview={setPreviewUrl}
          />
        </div>

        {/* 右:tabs */}
        <aside className="material-card hidden w-[300px] shrink-0 flex-col overflow-hidden rounded-[24px] xl:flex">
          {renderRightTabs()}
        </aside>
      </div>

      <StudioDrawer
        id="studio-palette-drawer"
        open={paletteOpen}
        onClose={closePalette}
        side="left"
        title="能力库"
      >
        <div className="h-full [&>aside]:h-full [&>aside]:w-full">
          <NodePalette
            onPick={(preset) => {
              onPalettePick(preset);
              closePalette();
            }}
          />
        </div>
      </StudioDrawer>

      <StudioDrawer
        id="studio-inspector-drawer"
        open={inspectorOpen}
        onClose={closeInspector}
        side="right"
        title="参数与资产"
        widthClass="w-[min(24rem,calc(100vw-1rem))]"
      >
        <div className="h-full">{renderRightTabs()}</div>
      </StudioDrawer>

      {/* 历史抽屉:右侧滑出 */}
      {historyOpen && (
        <div
          className="fixed inset-0 z-[90]"
          onClick={() => setHistoryOpen(false)}
        >
          <div className="absolute inset-0 bg-ink-900/20" />
          <aside
            onClick={(e) => e.stopPropagation()}
            className="absolute top-0 right-0 h-full w-full sm:w-[340px] bg-cream-50 border-l border-cream-400 shadow-lift flex flex-col"
          >
            <div className="h-12 px-4 flex items-center justify-between border-b border-cream-400/60 shrink-0 bg-cream-100/80 backdrop-blur-md">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] uppercase tracking-eyebrow text-ink-500">History</span>
                <span className="h-3 w-px bg-cream-400" />
                <span className="font-serif text-sm text-ink-900">最近 {history.length} / 20</span>
              </div>
              <button onClick={() => setHistoryOpen(false)} className="text-ink-500 hover:text-ink-900 text-sm w-6 h-6 inline-flex items-center justify-center rounded hover:bg-cream-200/60">✕</button>
            </div>
            <div className="px-4 py-2 border-b border-cream-400/60 shrink-0 flex items-center gap-1">
              {(['all', 'favorites'] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => setHistoryFilter(k)}
                  className={`px-2.5 py-1 text-[11px] rounded-full transition-colors ${
                    historyFilter === k
                      ? 'bg-ink-900 text-cream-50'
                      : 'bg-cream-200/60 text-ink-600 hover:bg-cream-200'
                  }`}
                >
                  {k === 'all' ? `全部 (${history.length})` : `收藏 (${history.filter((h) => h.favorited).length})`}
                </button>
              ))}
              <div className="ml-auto">
                {history.length > 0 && (
                  <button
                    onClick={() => { setHistory([]); toast.success('已清空历史'); }}
                    className="px-2 py-1 text-[10px] text-ink-400 hover:text-red-600 transition-colors"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {filteredHistory.length === 0 ? (
                <div className="px-4 py-16 text-center">
                  <div className="text-3xl mb-2 opacity-40">🕰</div>
                  <div className="text-xs text-ink-500">
                    {historyFilter === 'favorites' ? '还没收藏任何记录' : '运行节点后会出现在这里'}
                  </div>
                </div>
              ) : (
                filteredHistory.map((h) => (
                  <div
                    key={h.id}
                    className="group relative flex gap-3 p-2 rounded-lg bg-white border border-cream-400/60 hover:border-claude-300 hover:shadow-soft transition-all"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={h.thumbUrl}
                      alt={h.label}
                      onClick={() => setPreviewUrl(h.thumbUrl)}
                      className="w-14 h-14 rounded-md object-cover bg-cream-200 cursor-zoom-in shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink-900 truncate">{h.label}</span>
                        <span className="text-[10px] text-ink-400 tabular-nums shrink-0">×{h.count}</span>
                      </div>
                      <div className="text-[10px] text-ink-500 line-clamp-2 mt-0.5">{h.prompt}</div>
                      <div className="text-[10px] text-ink-400 mt-1 tabular-nums">
                        {new Date(h.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                    <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 flex gap-0.5 transition-opacity">
                      <button
                        onClick={() => setHistory((prev) => prev.map((x) => x.id === h.id ? { ...x, favorited: !x.favorited } : x))}
                        className={`w-6 h-6 rounded inline-flex items-center justify-center text-[11px] ${
                          h.favorited ? 'bg-claude-orange text-white' : 'bg-cream-200/80 text-ink-500 hover:text-claude-orange'
                        }`}
                        title={h.favorited ? '取消收藏' : '收藏'}
                      >♥</button>
                      <button
                        onClick={() => h.nodeId && runOneNode(h.nodeId)}
                        disabled={!h.nodeId || !nodes.some((n) => n.id === h.nodeId)}
                        className="w-6 h-6 rounded inline-flex items-center justify-center text-[10px] bg-cream-200/80 text-ink-500 hover:text-ink-900 disabled:opacity-30 disabled:cursor-not-allowed"
                        title={h.nodeId && nodes.some((n) => n.id === h.nodeId) ? '重新运行' : '原节点已删除'}
                      >↻</button>
                      <button
                        onClick={() => setHistory((prev) => prev.filter((x) => x.id !== h.id))}
                        className="w-6 h-6 rounded inline-flex items-center justify-center text-[10px] bg-cream-200/80 text-ink-500 hover:text-red-600"
                        title="删除"
                      >🗑</button>
                    </div>
                    {h.favorited && (
                      <div className="absolute top-0 left-0 w-1 h-full bg-claude-orange rounded-l-lg" />
                    )}
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}

      {/* 变体 filmstrip:固定在底部,显示最近 4 张产出 */}
      {variants.length > 0 && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-[40] pointer-events-none">
          <div
            className="pointer-events-auto inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white/90 backdrop-blur-md border border-cream-400 shadow-lift"
            title={`最近 ${Math.min(4, variants.length)} 张 / 共 ${variants.length}`}
          >
            <span className="text-[10px] uppercase tracking-eyebrow text-ink-500 px-1">Variants</span>
            {variants.slice(0, 4).map((v, i) => (
              <button
                key={v.id}
                onClick={() => setPreviewUrl(v.url)}
                className={`relative w-14 h-14 rounded-md overflow-hidden border-2 transition-all hover:scale-105 ${
                  i === 0 ? 'border-claude-orange shadow-ringClaude' : 'border-cream-400 hover:border-claude-300'
                }`}
                title="查看大图"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={v.url} alt={`variant ${i + 1}`} className="w-full h-full object-cover" />
                {i === 0 && (
                  <span className="absolute top-0.5 left-0.5 text-[8px] px-1 bg-claude-orange text-white rounded">NEW</span>
                )}
                {v.best && (
                  <span className="absolute bottom-0.5 right-0.5 text-[8px] px-1 bg-emerald-600 text-white rounded">★</span>
                )}
              </button>
            ))}
            {variants.length > 4 && (
              <button
                onClick={() => setTabKey('variants')}
                className="text-[10px] text-ink-500 hover:text-ink-900 px-2"
              >
                +{variants.length - 4}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 上传弹层(全屏) */}
      {showUploader && (
        <div
          className="fixed inset-0 z-[100] bg-ink-900/40 backdrop-blur-sm flex items-center justify-center p-6"
          onClick={() => setShowUploader(false)}
        >
          <div onClick={(e) => e.stopPropagation()} className="bg-white border border-cream-400 rounded-2xl shadow-lift w-full max-w-lg p-5">
            <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 mb-1 inline-flex items-center gap-2">
              <span className="w-1 h-1 bg-claude-orange rounded-full" />
              Upload
            </div>
            <h3 className="font-serif text-lg text-ink-900 mb-3">为节点上传原图<span className="text-claude-orange">.</span></h3>
            <FileUploader onUploaded={onUploaderResult} />
            <div className="mt-3 flex justify-end">
              <button onClick={() => setShowUploader(false)} className="px-3 py-1.5 text-xs text-ink-500 hover:text-ink-900">取消</button>
            </div>
          </div>
        </div>
      )}

      {/* 大图预览 */}
      {previewUrl && (
        <div
          className="fixed inset-0 z-[100] bg-ink-900/85 backdrop-blur-sm flex items-center justify-center p-6 cursor-zoom-out"
          onClick={() => setPreviewUrl(null)}
        >
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewUrl} alt="预览" className="max-w-[90vw] max-h-[90vh] rounded-lg shadow-lift" />
            <button
              onClick={() => setPreviewUrl(null)}
              className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-ink-900 shadow-lift inline-flex items-center justify-center hover:bg-cream-100"
              aria-label="关闭"
            >✕</button>
          </div>
        </div>
      )}

      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </main>
  );
}

const STUDIO_DRAWER_FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function StudioDrawer({
  id,
  open,
  onClose,
  side,
  title,
  widthClass = 'w-[min(20rem,calc(100vw-2rem))]',
  children,
}: {
  id: string;
  open: boolean;
  onClose: () => void;
  side: 'left' | 'right';
  title: React.ReactNode;
  widthClass?: string;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusable = panelRef.current.querySelectorAll<HTMLElement>(STUDIO_DRAWER_FOCUSABLE);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panelRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    const focusFrame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocusedRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[95] xl:hidden">
      <div
        className="absolute inset-0 bg-ink-900/30 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`absolute inset-y-0 ${side === 'left' ? 'left-0 border-r' : 'right-0 border-l'} ${widthClass} max-w-full overflow-hidden border-cream-400 bg-cream-50 shadow-lift flex flex-col`}
      >
        <div className="h-12 shrink-0 flex items-center justify-between gap-3 border-b border-cream-400/60 bg-cream-100/80 px-4 backdrop-blur-md">
          <div id={titleId} className="min-w-0 truncate font-serif text-base text-ink-900">
            {title}<span className="text-claude-orange">.</span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-500 transition-colors hover:bg-cream-200/60 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
            aria-label={`关闭${typeof title === 'string' ? title : '面板'}`}
          >
            <X size={16} strokeWidth={1.8} aria-hidden />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-hidden">{children}</div>
      </aside>
    </div>
  );
}

// ─── 跨境电商 prompt 建议片(8 个) ─────────────────────────
const PROMPT_CHIPS: { label: string; append: string }[] = [
  { label: '亚马逊主图白底', append: ', pure white background #FFFFFF, studio lighting, e-commerce hero shot, 1:1' },
  { label: '北欧极简家居', append: ', placed in scandinavian living room, oak wood, soft natural daylight' },
  { label: 'INS 风生活方式', append: ', lifestyle flat lay, warm sunlight, instagrammable, pastel palette' },
  { label: '专业棚拍打光', append: ', three-point softbox lighting, seamless paper backdrop, 35mm DSLR' },
  { label: '黑五大促海报', append: ', black friday sale poster, bold typography overlay, dramatic red and gold' },
  { label: '高奢品质感', append: ', luxury product photography, marble surface, gold accents, shallow depth of field' },
  { label: '户外自然光', append: ', outdoor natural light, golden hour, lifestyle outdoor scene' },
  { label: '3D 等距模型', append: ', isometric 3D render, clean shading, octane render, soft global illumination' },
];

// ─── 风格预设(4 个) ──────────────────────────────────────
const STYLE_PRESETS: { id: 'photo' | '3d' | 'illustration' | 'minimal'; label: string; icon: string; hint: string }[] = [
  { id: 'photo',        label: '写实摄影', icon: '📷', hint: 'photorealistic, 35mm film, natural lighting' },
  { id: '3d',           label: '3D 渲染', icon: '🧊', hint: '3D render, octane, soft global illumination' },
  { id: 'illustration', label: '插画',     icon: '🎨', hint: 'illustration, vector style, flat colors' },
  { id: 'minimal',      label: '极简',     icon: '⚪', hint: 'minimalist, clean composition, negative space' },
];

// ─── 宽高比 4 选项 ────────────────────────────────────────
const ASPECT_RATIOS: { id: '1:1' | '4:5' | '16:9' | '9:16'; label: string; w: number; h: number; hint: string }[] = [
  { id: '1:1',  label: '1:1',  w: 32, h: 32, hint: '主图 / 头像' },
  { id: '4:5',  label: '4:5',  w: 28, h: 35, hint: 'INS / 详情页' },
  { id: '16:9', label: '16:9', w: 40, h: 22, hint: 'Banner / 横版' },
  { id: '9:16', label: '9:16', w: 22, h: 40, hint: '短视频 / Story' },
];

// ─── 右栏「参数」tab(选中节点的属性) ─────────────────────────
function NodePropsPanel({
  node,
  onChange,
  onRun,
  onCopyApi,
  onPreview,
  onUploadClick,
  requireUpload = false,
  runDisabledReason,
}: {
  node: StudioNode | null;
  onChange: (p: Partial<ImageNodeData>) => void;
  onRun: () => void;
  onCopyApi: () => void;
  onPreview: (url: string) => void;
  onUploadClick: () => void;
  requireUpload?: boolean;
  runDisabledReason?: string | null;
}) {
  // 拖拽参考图 hover 高亮
  const [dragOver, setDragOver] = useState(false);
  const onDropFile = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (requireUpload) { setDragOver(false); toast.info('任务原图需要通过上传器保存和审核，请选择要上传的图片'); onUploadClick(); return; }
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('只支持图片');
      return;
    }
    // 用 dataURL 本地预览(无后端依赖,演示用)
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      onChange({
        ownSource: { assetId: `local_${Date.now().toString(36)}`, cdnUrl: url, mimeType: file.type, name: file.name },
      });
      toast.success(`已附参考图「${file.name}」(本地)`);
    };
    reader.readAsDataURL(file);
  }, [onChange, requireUpload, onUploadClick]);

  if (!node) {
    return (
      <div className="px-4 py-10 text-center">
        <div className="text-3xl mb-2 opacity-50">🎚</div>
        <div className="text-xs text-ink-500">选中一个节点查看参数</div>
        <div className="text-[10px] text-ink-400 mt-1">或从左侧拖能力到画布</div>
      </div>
    );
  }
  const d = node.data;
  const ext = d as ImageNodeData & {
    negativePrompt?: string;
    aspectRatio?: '1:1' | '4:5' | '16:9' | '9:16';
    stylePreset?: 'photo' | '3d' | 'illustration' | 'minimal';
  };
  const appendToPrompt = (txt: string) => {
    const next = d.prompt.trim().length === 0 ? txt.replace(/^,\s*/, '') : `${d.prompt.trimEnd()}${txt}`;
    onChange({ prompt: next });
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-cream-300/60 px-4 pb-4 pt-2">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">能力</div>
            <div className="truncate text-base font-semibold leading-snug text-ink-900">{d.featureLabel}</div>
            <div className="text-[10px] text-ink-400 mt-0.5 font-mono">{d.featureCode} · #{node.id.slice(-6)}</div>
          </div>
          <button
            onClick={onCopyApi}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[10px] rounded border border-cream-400 bg-white text-ink-600 hover:text-ink-900 hover:border-claude-300 transition-colors"
            title="复制为 cURL API 调用"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="9" y="9" width="13" height="13" rx="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
            复制 API
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {/* prompt */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">Prompt</label>
          <textarea
            value={d.prompt}
            onChange={(e) => onChange({ prompt: e.target.value })}
            rows={4}
            placeholder="例如:放在北欧风格客厅,午后阳光,柔和色调..."
            className="material-inset w-full px-3 py-3 text-sm border border-transparent rounded-2xl
                       focus:outline-none focus:border-claude-500 focus:shadow-ringClaude
                       placeholder-ink-400 transition-all resize-none"
          />
          <div className="text-[10px] text-ink-400 mt-1 flex justify-between">
            <span>留空 → 用系统默认 prompt</span>
            <span className="tabular-nums">{d.prompt.length}</span>
          </div>
          {/* Prompt 建议片(可点击追加) */}
          <div className="mt-2 flex flex-wrap gap-1">
            {PROMPT_CHIPS.map((c) => (
              <button
                key={c.label}
                onClick={() => appendToPrompt(c.append)}
                className="px-2 py-0.5 text-[10px] rounded-full border border-cream-400 bg-cream-100/60 text-ink-600 hover:bg-claude-50 hover:border-claude-300 hover:text-claude-700 transition-colors"
                title={c.append}
              >
                + {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Negative prompt */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">
            Negative Prompt <span className="text-ink-400 font-normal">· 不希望出现的元素</span>
          </label>
          <textarea
            value={ext.negativePrompt ?? ''}
            onChange={(e) => onChange({ negativePrompt: e.target.value } as Partial<ImageNodeData>)}
            rows={2}
            placeholder="例如:低分辨率,水印,变形,多余的手指..."
            className="material-inset w-full px-3 py-3 text-xs border border-transparent rounded-2xl
                       focus:outline-none focus:border-claude-500 focus:shadow-ringClaude
                       placeholder-ink-400 transition-all resize-none"
          />
        </div>

        {/* 宽高比 grid */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">画幅 Aspect Ratio</label>
          <div className="grid grid-cols-4 gap-1.5">
            {ASPECT_RATIOS.map((r) => {
              const active = (ext.aspectRatio ?? '1:1') === r.id;
              return (
                <button
                  key={r.id}
                  onClick={() => onChange({ aspectRatio: r.id } as Partial<ImageNodeData>)}
                  title={r.hint}
                  className={`group flex flex-col items-center gap-1 py-2 rounded-lg border transition-all ${
                    active
                      ? 'bg-claude-50 border-claude-300 shadow-ringClaude'
                      : 'bg-white border-cream-400 hover:border-claude-300'
                  }`}
                >
                  <div
                    style={{ width: `${r.w * 0.55}px`, height: `${r.h * 0.55}px` }}
                    className={`rounded-sm ${active ? 'bg-claude-orange' : 'bg-ink-300 group-hover:bg-claude-400'}`}
                  />
                  <span className={`text-[10px] tabular-nums ${active ? 'text-claude-700 font-medium' : 'text-ink-500'}`}>{r.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 风格预设 */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">风格 Style</label>
          <div className="grid grid-cols-4 gap-1.5">
            {STYLE_PRESETS.map((s) => {
              const active = ext.stylePreset === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => {
                    onChange({ stylePreset: active ? undefined : s.id } as Partial<ImageNodeData>);
                    if (!active) appendToPrompt(`, ${s.hint}`);
                  }}
                  title={s.hint}
                  className={`flex flex-col items-center gap-0.5 py-2 rounded-lg border transition-all ${
                    active
                      ? 'bg-claude-50 border-claude-300 shadow-ringClaude'
                      : 'bg-white border-cream-400 hover:border-claude-300'
                  }`}
                >
                  <span className="text-base leading-none">{s.icon}</span>
                  <span className={`text-[9px] ${active ? 'text-claude-700 font-medium' : 'text-ink-500'}`}>{s.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 参考图拖拽区(只对 acceptsSource 节点) */}
        {d.acceptsSource && (
          <div>
            <label className="block text-xs font-medium text-ink-700 mb-1.5">
              参考图 <span className="text-ink-400 font-normal">· 拖入或点击上传</span>
            </label>
            {d.ownSource ? (
              <div className="relative group rounded-lg overflow-hidden border border-cream-400 bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={d.ownSource.cdnUrl}
                  alt={d.ownSource.name}
                  onClick={() => onPreview(d.ownSource!.cdnUrl)}
                  className="w-full h-32 object-cover cursor-zoom-in"
                />
                <div className="absolute inset-x-0 bottom-0 px-2 py-1 bg-scrim/70 text-white text-[10px] truncate">
                  {d.ownSource.name}
                </div>
                <button
                  onClick={() => onChange({ ownSource: undefined })}
                  className="absolute top-1 right-1 w-6 h-6 rounded-full bg-white/90 text-ink-600 hover:text-red-600 inline-flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity"
                  title="移除参考图"
                >✕</button>
              </div>
            ) : (
              <div
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDropFile}
                onClick={onUploadClick}
                className={`rounded-lg border-2 border-dashed py-6 px-3 text-center cursor-pointer transition-all ${
                  dragOver
                    ? 'border-claude-orange bg-claude-50/60'
                    : 'border-cream-400 bg-cream-100/40 hover:border-claude-300 hover:bg-cream-100/60'
                }`}
              >
                <div className="text-xl mb-1 opacity-60">🖼</div>
                <div className="text-[11px] text-ink-600">
                  {dragOver ? '松手以附上参考图' : '拖拽图片到此处'}
                </div>
                <div className="text-[10px] text-ink-400 mt-0.5">或点击打开上传器</div>
              </div>
            )}
          </div>
        )}

        {/* count */}
        <div>
          <label className="flex items-center justify-between text-xs font-medium text-ink-700 mb-1.5">
            <span>出图数量</span>
            <span className="text-claude-orange tabular-nums">{d.count}</span>
          </label>
          <input
            type="range" min={1} max={6} value={d.count}
            onChange={(e) => onChange({ count: Number(e.target.value) })}
            className="w-full accent-claude-orange"
          />
          <div className="flex justify-between text-[10px] text-ink-400 mt-1 tabular-nums">
            {[1, 2, 3, 4, 5, 6].map((n) => <span key={n}>{n}</span>)}
          </div>
        </div>

        {/* 当前状态卡 + 队列进度 */}
        {d.runtime && (
          <div className="px-3 py-2.5 rounded-lg bg-white border border-cream-400 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-ink-500">状态</span>
              <span className="inline-flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${
                  d.runtime.status === 'done' ? 'bg-emerald-500'
                  : d.runtime.status === 'failed' ? 'bg-red-500'
                  : d.runtime.status === 'idle' ? 'bg-ink-300'
                  : 'bg-claude-500 animate-pulse'
                }`} />
                {{ done: '完成', failed: '失败', idle: '空闲', queued: '排队', running: '生成中' }[d.runtime.status]}
              </span>
            </div>
            {/* 进度条:running / queued 时显示动效;done 显示满条 */}
            {(d.runtime.status === 'running' || d.runtime.status === 'queued' || d.runtime.status === 'done') && (
              <div className="mt-2 h-1 rounded-full bg-cream-200 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    d.runtime.status === 'done' ? 'bg-emerald-500 w-full'
                    : d.runtime.status === 'running' ? 'bg-claude-orange w-2/3 animate-pulse'
                    : 'bg-claude-300 w-1/4'
                  }`}
                />
              </div>
            )}
            {d.runtime.error && (
              <div className="mt-2 text-[11px] text-red-600 break-words">{d.runtime.error}</div>
            )}
            {d.runtime.jobId && (
              <div className="mt-1.5 text-[10px] text-ink-400 font-mono truncate" title={d.runtime.jobId}>
                {d.runtime.jobId.slice(0, 8)}…
              </div>
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-cream-300/60 p-4">
        <button
          onClick={onRun}
          disabled={!!runDisabledReason || d.runtime?.status === 'running' || d.runtime?.status === 'queued'}
          title={runDisabledReason ?? undefined}
          className="group w-full inline-flex items-center justify-center gap-2 py-3 rounded-full font-medium text-sm
                     bg-ink-900 text-cream-50 shadow-soft
                     hover:bg-ink-800 hover:shadow-lift hover:-translate-y-[1px]
                     active:translate-y-0
                     disabled:bg-ink-300 disabled:shadow-none disabled:cursor-not-allowed
                     transition-all duration-150"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <polygon points="5 3 21 12 5 21" />
          </svg>
          运行此节点 ({d.count} 张)
        </button>
      </div>
    </div>
  );
}
