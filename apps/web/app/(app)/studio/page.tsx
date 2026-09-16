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
import { History, Keyboard, PanelLeft, Play, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { FEATURES, type FeatureCode } from '@linkfox/shared';
import { api } from '@/lib/api';
import { toast } from '@/components/ui/toast';
import { friendlyError } from '@/lib/error-message';
import { FileUploader, type UploadedFile } from '@/components/upload/file-uploader';
import { CanvasSkeleton } from '@/components/skeleton';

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
import { AssetLibrary } from '@/components/studio/asset-library';
import { PresetGallery, BUILT_IN_PRESETS } from '@/components/studio/preset-gallery';
import { ShortcutHelp, useShortcutHelpToggle } from '@/components/studio/shortcut-help';
import { NodePalette } from '@/components/studio/node-palette';
import { PRESET_BY_ID, type NodePreset } from '@/lib/studio/node-catalog';
import { Chip } from '@/components/ui/primitives';
import type { Asset } from '@/lib/studio/types';

// ─── ApiAdapter 适配 lib/api ─────────────────────────────────
const apiAdapter: ApiAdapter = {
  createJob: (input) => api.createJob({ featureCode: input.featureCode, inputs: { ...input } }),
  getJob: (jobId) => api.getJob(jobId),
};

export default function StudioPage() {
  return (
    <Suspense fallback={<div className="p-10 text-ink-400 text-sm">加载工作台…</div>}>
      <StudioPageInner />
    </Suspense>
  );
}

function StudioPageInner() {
  const urlParams = useSearchParams();
  const initialFeature = (urlParams.get('feature') as FeatureCode) || null;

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

  // ─── 节点回调(注入到 ImageNode data) ─────────────────────
  const patchNode = useCallback((id: string, patch: Partial<ImageNodeData>) => {
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  }, []);
  const deleteNode = useCallback((id: string) => {
    setNodes((prev) => prev.filter((n) => n.id !== id));
    setEdges((prev) => prev.filter((e) => e.source !== id && e.target !== id));
    setSelectedId((s) => (s === id ? null : s));
  }, []);

  // ─── 单节点 run ───────────────────────────────────────────
  const runOneNode = useCallback(async (id: string) => {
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
    try {
      const rt = await runNode(dagNode, src, apiAdapter, {
        onProgress: (_id, r) => patchNode(id, { runtime: r }),
      });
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
    }
  }, [nodes, edges, patchNode, pushHistory]);

  // ─── Run-all:整图按拓扑执行 ───────────────────────────────
  const runAll = useCallback(async () => {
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
    try {
      const result = await runPipeline(dagNodes, dagEdges, apiAdapter, {
        onProgress: (id, rt) => patchNode(id, { runtime: rt }),
        concurrency: 2,
      });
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
      setRunningAll(false);
    }
  }, [nodes, edges, patchNode, pushHistory]);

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
  const reset = useCallback(() => {
    setNodes([]);
    setEdges([]);
    setSelectedId(null);
    setVariants([]);
  }, []);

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
      featureCode: d.featureCode,
      inputs: {
        prompt: d.prompt,
        negativePrompt: (d as any).negativePrompt ?? undefined,
        count: d.count,
        aspectRatio: (d as any).aspectRatio ?? '1:1',
        stylePreset: (d as any).stylePreset ?? undefined,
        sourceAssetId: d.ownSource?.assetId,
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
  }, [selectedNode]);

  const renderRightTabs = () => (
    <RightTabs
      value={tabKey}
      onChange={setTabKey}
      badges={{
        variants: variants.length > 0 ? variants.length : undefined,
        assets: assets.length > 0 ? assets.length : undefined,
      }}
      panels={{
        props: <NodePropsPanel node={selectedNode} onChange={(patch) => selectedNode && patchNode(selectedNode.id, patch)} onRun={() => selectedNode && runOneNode(selectedNode.id)} onCopyApi={copyAsApi} onPreview={setPreviewUrl} onUploadClick={() => selectedNode && onNodeUploadClick(selectedNode.id)} />,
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

  return (
    <main className="relative flex h-full min-h-0 flex-col bg-cream-50">
      {/* TopBar */}
      <header className="h-12 flex items-center justify-between gap-2 px-2 sm:px-4 border-b border-cream-400/60 bg-cream-100/80 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="text-[11px] uppercase tracking-eyebrow text-ink-500 inline-flex items-center gap-2 shrink-0">
            <span className="w-1 h-1 bg-claude-orange rounded-full" />
            Studio
          </div>
          <div className="hidden sm:block h-4 w-px bg-cream-400" />
          <div className="hidden sm:block font-serif text-base text-ink-900 truncate">
            AI Pipeline<span className="text-claude-orange">.</span>
          </div>
          <Chip tone="neutral" className="hidden md:inline-flex">DAG</Chip>
        </div>
        <div className="flex items-center gap-0.5 sm:gap-1 md:gap-2 shrink-0">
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
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs text-ink-600 transition-colors hover:bg-cream-200/60 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude"
            title="重置画布"
            aria-label="重置画布"
          >
            <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
            <span className="hidden md:inline">重置</span>
          </button>
          <button
            onClick={runAll}
            disabled={runningAll || nodes.length === 0}
            className="group inline-flex h-8 min-w-8 items-center justify-center gap-1.5 px-2 md:px-4 rounded-md text-xs font-medium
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

      {/* 主区域:左能力库 + DAG 画布 + 右 tabs */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* 左:50+ Coze 风预设(node-palette 自带搜索 + 7 分类 + tooltip) */}
        <div className="hidden h-full shrink-0 xl:flex">
          <NodePalette onPick={onPalettePick} />
        </div>

        {/* 中:DAG 画布 */}
        <div className="flex min-w-0 flex-1 overflow-hidden">
          <StudioCanvas
            nodes={nodes}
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
        <aside className="hidden w-80 shrink-0 flex-col border-l border-cream-400/60 bg-cream-100/30 xl:flex">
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
}: {
  node: StudioNode | null;
  onChange: (p: Partial<ImageNodeData>) => void;
  onRun: () => void;
  onCopyApi: () => void;
  onPreview: (url: string) => void;
  onUploadClick: () => void;
}) {
  // 拖拽参考图 hover 高亮
  const [dragOver, setDragOver] = useState(false);
  const onDropFile = useCallback((e: React.DragEvent) => {
    e.preventDefault();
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
  }, [onChange]);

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
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-cream-400/60 shrink-0">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-eyebrow text-ink-500 font-medium mb-1">能力</div>
            <div className="font-serif text-base text-ink-900 leading-snug truncate">{d.featureLabel}</div>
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
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* prompt */}
        <div>
          <label className="block text-xs font-medium text-ink-700 mb-1.5">Prompt</label>
          <textarea
            value={d.prompt}
            onChange={(e) => onChange({ prompt: e.target.value })}
            rows={4}
            placeholder="例如:放在北欧风格客厅,午后阳光,柔和色调..."
            className="w-full px-3 py-2.5 text-sm bg-white border border-cream-400 rounded-lg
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
            className="w-full px-3 py-2 text-xs bg-white border border-cream-400 rounded-lg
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
                <div className="absolute inset-x-0 bottom-0 px-2 py-1 bg-ink-900/70 text-cream-50 text-[10px] truncate">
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

      <div className="p-3 border-t border-cream-400/60 bg-cream-50/80 shrink-0">
        <button
          onClick={onRun}
          disabled={d.runtime?.status === 'running' || d.runtime?.status === 'queued'}
          className="group w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-lg font-medium text-sm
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
