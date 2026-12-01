/**
 * DAG runtime —— studio 图像生成 pipeline 的执行引擎。
 *
 * 一个 node = 一次 AI 图像生成调用。
 * 一条 edge = 上游 node 的 output[0] 作为下游 node 的 source。
 *
 * 提供:
 *   - 拓扑排序
 *   - 环检测
 *   - 单 node 执行(submit + poll)
 *   - 整图执行("run all" 按拓扑顺序串行 / 并行)
 *   - 状态机:idle → queued → running → done | failed
 *   - 失败时 fail-fast 或 continue,可配置
 *
 * 不依赖 React。
 */

import type { FeatureCode, ImageJobDetail } from '@linkfox/shared';

// ─── 类型 ────────────────────────────────────────────────────
export interface DagNode {
  id: string;
  featureCode: FeatureCode;
  /** 用户填的 prompt */
  prompt: string;
  /** 自有上传 source(如未被入边覆盖) */
  ownSource?: { assetId: string; cdnUrl: string; mimeType: string; name: string };
  /** 生成几张(每个 node 独立) */
  count: number;
  /** 节点位置 */
  position: { x: number; y: number };
  /** 显示名(自定义 label,可选) */
  label?: string;
}

export interface DagEdge {
  /** 上游 node id */
  source: string;
  /** 下游 node id */
  target: string;
}

export type NodeRuntimeStatus = 'idle' | 'queued' | 'running' | 'done' | 'failed';

export interface NodeRuntime {
  status: NodeRuntimeStatus;
  jobId?: string;
  outputs?: Array<{ id: string; url: string; mimeType: string }>;
  /** 当 status=failed 时的错误信息 */
  error?: string;
  /** 开始时间 / 完成时间 */
  startedAt?: number;
  finishedAt?: number;
}

/** Pipeline 总体状态:每个 node id → runtime */
export type RuntimeMap = Map<string, NodeRuntime>;

// ─── 图论辅助 ─────────────────────────────────────────────────

/** 邻接表:source → [targets] */
export function adjacency(edges: DagEdge[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const e of edges) {
    if (!m.has(e.source)) m.set(e.source, []);
    m.get(e.source)!.push(e.target);
  }
  return m;
}

/** 逆邻接表:target → [sources] */
export function reverseAdjacency(edges: DagEdge[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const e of edges) {
    if (!m.has(e.target)) m.set(e.target, []);
    m.get(e.target)!.push(e.source);
  }
  return m;
}

/** 入度计数 */
export function indegrees(nodes: DagNode[], edges: DagEdge[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const n of nodes) m.set(n.id, 0);
  for (const e of edges) m.set(e.target, (m.get(e.target) ?? 0) + 1);
  return m;
}

/** 拓扑排序(Kahn)—— 若有环则返回 null */
export function topoSort(nodes: DagNode[], edges: DagEdge[]): string[] | null {
  const adj = adjacency(edges);
  const indeg = indegrees(nodes, edges);
  const queue: string[] = [];
  const order: string[] = [];
  for (const n of nodes) if ((indeg.get(n.id) ?? 0) === 0) queue.push(n.id);

  while (queue.length > 0) {
    const u = queue.shift()!;
    order.push(u);
    for (const v of adj.get(u) ?? []) {
      indeg.set(v, (indeg.get(v) ?? 0) - 1);
      if ((indeg.get(v) ?? 0) === 0) queue.push(v);
    }
  }
  if (order.length !== nodes.length) return null;
  return order;
}

/** 简单环检测(DFS) */
export function hasCycle(nodes: DagNode[], edges: DagEdge[]): boolean {
  return topoSort(nodes, edges) === null;
}

/** 给一个 node 的上游 node ids(直接前驱) */
export function predecessors(nodeId: string, edges: DagEdge[]): string[] {
  return edges.filter((e) => e.target === nodeId).map((e) => e.source);
}

/** 给一个 node 的下游 node ids(直接后继) */
export function successors(nodeId: string, edges: DagEdge[]): string[] {
  return edges.filter((e) => e.source === nodeId).map((e) => e.target);
}

/** 找孤立节点(没有任何入边 + 出边) */
export function orphans(nodes: DagNode[], edges: DagEdge[]): string[] {
  const touched = new Set<string>();
  for (const e of edges) { touched.add(e.source); touched.add(e.target); }
  return nodes.filter((n) => !touched.has(n.id)).map((n) => n.id);
}

// ─── 数据流解析 ──────────────────────────────────────────────

/**
 * 给一个 node 解析它的 source URL。
 *   - 若有入边 + 上游已 done + 有 outputs → 用上游 outputs[0].url
 *   - 否则用 node.ownSource(用户自传)
 *   - 都没有 → null(表示该节点暂时跑不起来)
 */
export function resolveSourceForNode(
  node: DagNode,
  edges: DagEdge[],
  runtime: RuntimeMap,
): string | null {
  const preds = predecessors(node.id, edges);
  if (preds.length > 0) {
    const upstreamId = preds[0]; // 一对多时取第一个;支持多 source 留给将来扩展
    const upRt = runtime.get(upstreamId);
    if (upRt?.status === 'done' && upRt.outputs && upRt.outputs.length > 0) {
      return upRt.outputs[0].url;
    }
    return null; // 上游还没出
  }
  return node.ownSource?.cdnUrl ?? null;
}

// ─── 执行单节点 ──────────────────────────────────────────────

/** 调用方提供的 API 抽象 —— 易于测试 / 切换后端 */
export interface ApiAdapter {
  createJob: (input: {
    featureCode: FeatureCode;
    prompt?: string;
    sourceImageUrls?: string[];
    count?: number;
    quality?: '1k' | '2k';
  }) => Promise<{ jobId: string }>;
  getJob: (jobId: string) => Promise<ImageJobDetail>;
}

export interface RunNodeOptions {
  /** 拉 job 状态的间隔 */
  pollMs?: number;
  /** 总超时(秒,默认 180) */
  timeoutSec?: number;
  /** 进度回调(每次轮询拿到 detail 都触发) */
  onProgress?: (id: string, rt: NodeRuntime) => void;
  /** AbortSignal */
  signal?: AbortSignal;
}

/**
 * 执行单个节点(submit + poll 直到 done / failed / timeout)。
 * 返回最终 runtime,不直接改外部 map(由调用方决定)。
 */
export async function runNode(
  node: DagNode,
  source: string | null,
  api: ApiAdapter,
  opts: RunNodeOptions = {},
): Promise<NodeRuntime> {
  const pollMs = opts.pollMs ?? 1500;
  const timeoutSec = opts.timeoutSec ?? 180;
  const started = Date.now();
  if (opts.signal?.aborted) return { status: 'failed', error: '已取消', startedAt: started, finishedAt: started };
  const initRt: NodeRuntime = { status: 'queued', startedAt: started };
  opts.onProgress?.(node.id, initRt);

  let jobId: string;
  try {
    const res = await api.createJob({
      featureCode: node.featureCode,
      prompt: node.prompt || undefined,
      sourceImageUrls: source ? [source] : undefined,
      count: node.count,
      quality: '1k',
    });
    jobId = res.jobId;
  } catch (e: any) {
    const rt: NodeRuntime = {
      status: 'failed',
      error: e?.message ?? '提交任务失败',
      startedAt: started,
      finishedAt: Date.now(),
    };
    opts.onProgress?.(node.id, rt);
    return rt;
  }

  const runningRt: NodeRuntime = { status: 'running', jobId, startedAt: started };
  opts.onProgress?.(node.id, runningRt);

  // 轮询
  const deadline = started + timeoutSec * 1000;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (opts.signal?.aborted) {
      const rt: NodeRuntime = { status: 'failed', error: '已取消', jobId, startedAt: started, finishedAt: Date.now() };
      opts.onProgress?.(node.id, rt);
      return rt;
    }
    if (Date.now() > deadline) {
      const rt: NodeRuntime = { status: 'failed', error: `超时(${timeoutSec}s)`, jobId, startedAt: started, finishedAt: Date.now() };
      opts.onProgress?.(node.id, rt);
      return rt;
    }
    try {
      const d = await api.getJob(jobId);
      if (d.status === 'done') {
        const outs = (d.outputs ?? []).map((o) => ({ id: o.id, url: o.cdnUrl, mimeType: o.mimeType }));
        const rt: NodeRuntime = {
          status: 'done', jobId, outputs: outs, startedAt: started, finishedAt: Date.now(),
        };
        opts.onProgress?.(node.id, rt);
        return rt;
      }
      if (d.status === 'failed' || d.status === 'canceled') {
        const rt: NodeRuntime = {
          status: 'failed', jobId,
          error: d.errorMsg ?? `任务 ${d.status}`,
          startedAt: started, finishedAt: Date.now(),
        };
        opts.onProgress?.(node.id, rt);
        return rt;
      }
      // 仍在 queued/running → emit running
      opts.onProgress?.(node.id, { status: 'running', jobId, startedAt: started });
    } catch {
      // 暂时拿不到状态,继续等
    }
    await sleep(pollMs);
  }
}

function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

// ─── 执行整图(pipeline) ──────────────────────────────────

export interface RunPipelineOptions extends RunNodeOptions {
  /** 一个 node 失败时是否继续(默认 fail-fast) */
  continueOnError?: boolean;
  /** 并行度:同一层最多同时跑几个(默认 1 = 全串行) */
  concurrency?: number;
}

export interface RunPipelineResult {
  /** 最终每个 node 的 runtime */
  runtimes: RuntimeMap;
  /** 总用时(ms) */
  totalMs: number;
  /** 失败的 node 数量 */
  failed: number;
  /** 是否因为环而拒绝执行 */
  cycle?: boolean;
}

/**
 * 拓扑执行整图。每个节点拿到 sourceUrl 后调用 runNode。
 *   - 上游 done 后才跑下游
 *   - concurrency=N 时同一拓扑层最多并行 N 个
 *   - fail-fast 默认:一旦某节点失败,下游不会跑
 */
export async function runPipeline(
  nodes: DagNode[],
  edges: DagEdge[],
  api: ApiAdapter,
  opts: RunPipelineOptions = {},
): Promise<RunPipelineResult> {
  const order = topoSort(nodes, edges);
  if (!order) return { runtimes: new Map(), totalMs: 0, failed: 0, cycle: true };

  const runtime: RuntimeMap = new Map();
  for (const n of nodes) runtime.set(n.id, { status: 'idle' });

  const startAll = Date.now();
  const concurrency = Math.max(1, opts.concurrency ?? 1);
  const failedSet = new Set<string>();

  // 分层 BFS(把可同时跑的节点放一层)—— 拿入度=0 + 上游都 done 的子集
  const adj = adjacency(edges);
  const indeg = indegrees(nodes, edges);
  const ready: string[] = order.filter((id) => (indeg.get(id) ?? 0) === 0);

  while (ready.length > 0) {
    const batch = ready.splice(0, concurrency);
    await Promise.all(
      batch.map(async (id) => {
        const node = nodes.find((n) => n.id === id)!;
        // 解析 source
        const src = resolveSourceForNode(node, edges, runtime);
        const rt = await runNode(node, src, api, opts);
        runtime.set(id, rt);
        if (rt.status === 'failed') failedSet.add(id);
        // 下游入度 -1,如果上游有 failed 且非 continueOnError,跳过下游
        for (const v of adj.get(id) ?? []) {
          if (rt.status === 'failed' && !opts.continueOnError) {
            // 标 skipped(沿用 failed 名义,但带 error="upstream failed")
            runtime.set(v, { status: 'failed', error: '上游失败,已跳过', startedAt: Date.now(), finishedAt: Date.now() });
            failedSet.add(v);
            // 进一步级联跳过它的下游
            cascadeFail(v, adj, runtime, failedSet);
            continue;
          }
          indeg.set(v, (indeg.get(v) ?? 0) - 1);
          if ((indeg.get(v) ?? 0) === 0) ready.push(v);
        }
      }),
    );
  }
  return {
    runtimes: runtime,
    totalMs: Date.now() - startAll,
    failed: failedSet.size,
  };
}

function cascadeFail(nodeId: string, adj: Map<string, string[]>, runtime: RuntimeMap, failedSet: Set<string>): void {
  const stack = [nodeId];
  while (stack.length > 0) {
    const u = stack.pop()!;
    for (const v of adj.get(u) ?? []) {
      if (failedSet.has(v)) continue;
      runtime.set(v, { status: 'failed', error: '上游链路失败' });
      failedSet.add(v);
      stack.push(v);
    }
  }
}

// ─── 校验 / 准备状态 ──────────────────────────────────────────

export interface DagIssue {
  level: 'error' | 'warning';
  code: 'empty' | 'cycle' | 'orphan' | 'missing_source' | 'duplicate_id';
  message: string;
  nodeId?: string;
}

/** 静态校验图(执行前用) */
export function validateDag(nodes: DagNode[], edges: DagEdge[]): DagIssue[] {
  const issues: DagIssue[] = [];
  if (nodes.length === 0) {
    issues.push({ level: 'error', code: 'empty', message: '画布上还没有节点' });
    return issues;
  }
  // id 唯一
  const seen = new Set<string>();
  for (const n of nodes) {
    if (seen.has(n.id)) issues.push({ level: 'error', code: 'duplicate_id', message: `节点 id 重复: ${n.id}`, nodeId: n.id });
    seen.add(n.id);
  }
  // 环
  if (hasCycle(nodes, edges)) {
    issues.push({ level: 'error', code: 'cycle', message: '存在循环依赖' });
  }
  // 孤立(警告)
  if (nodes.length > 1) {
    for (const id of orphans(nodes, edges)) {
      issues.push({ level: 'warning', code: 'orphan', message: `节点 ${id} 没有任何连线`, nodeId: id });
    }
  }
  // 源缺失:无入边 + 无 ownSource + 该能力需要原图 → 跑不起
  for (const n of nodes) {
    const hasUpstream = edges.some((e) => e.target === n.id);
    const hasOwn = Boolean(n.ownSource);
    if (!hasUpstream && !hasOwn) {
      // 注:这里没有 featureMeta,无法判断 acceptsSource;由调用方传 featureMeta 表更好
      // 占位:给个 warning,UI 再叠加更精细的判断
      issues.push({ level: 'warning', code: 'missing_source', message: `节点 ${n.id} 没有原图也没接上游`, nodeId: n.id });
    }
  }
  return issues;
}

/** 统计当前 runtime 概况 */
export function summarizeRuntime(runtime: RuntimeMap): { idle: number; queued: number; running: number; done: number; failed: number } {
  const s = { idle: 0, queued: 0, running: 0, done: 0, failed: 0 };
  for (const r of runtime.values()) {
    s[r.status]++;
  }
  return s;
}

/** 给一个 node id 取它的 outputs(给 UI 拼缩略图) */
export function getOutputs(runtime: RuntimeMap, nodeId: string): NodeRuntime['outputs'] {
  return runtime.get(nodeId)?.outputs;
}

/** 把 NodeRuntime 序列化(写 localStorage 等场景) */
export function runtimeToJson(rt: RuntimeMap): string {
  return JSON.stringify(Array.from(rt.entries()));
}
export function runtimeFromJson(json: string): RuntimeMap {
  try {
    const arr = JSON.parse(json) as Array<[string, NodeRuntime]>;
    return new Map(arr);
  } catch {
    return new Map();
  }
}
