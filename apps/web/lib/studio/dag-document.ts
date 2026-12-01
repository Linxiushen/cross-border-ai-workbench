import { FEATURES, type FeatureCode } from '@linkfox/shared';
import type { Edge, Node } from '@xyflow/react';
import type { ImageNodeData } from '@/components/studio/image-node';

export const DAG_DOCUMENT_VERSION = 1;
export const DAG_DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;
export const DAG_DOCUMENT_MAX_NODES = 150;
export const DAG_DOCUMENT_MAX_EDGES = 300;
const FORMAT = 'neptune-studio-dag';

interface DocumentNode {
  id: string;
  featureCode: FeatureCode;
  label: string;
  position: { x: number; y: number };
  prompt: string;
  count: number;
  ownSource?: { assetId: string; cdnUrl: string; mimeType: string; name: string };
  negativePrompt?: string;
  aspectRatio?: string;
  stylePreset?: string;
}

export interface DagDocument {
  format: typeof FORMAT;
  schemaVersion: typeof DAG_DOCUMENT_VERSION;
  name: string;
  updatedAt: string;
  nodes: DocumentNode[];
  edges: Array<{ id: string; source: string; target: string }>;
}

type ImageNode = Node<ImageNodeData>;

export function dagStorageKey(tenantId: string, userId: string, taskId?: string | null, artifactId?: string | null) {
  if (!tenantId || !userId) throw new Error('无法确定工程所属账户');
  return `neptune.studio.dag.v1:${encodeURIComponent(tenantId)}:${encodeURIComponent(userId)}${taskId ? `:task:${encodeURIComponent(taskId)}${artifactId ? `:artifact:${encodeURIComponent(artifactId)}` : ''}` : ''}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number, label: string, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) throw new Error(`${label}格式无效`);
  return value;
}

function persistedUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 8192) return false;
  if (/^\/(?!\/)/.test(value)) return true;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

export function makeDagDocument(nodes: ImageNode[], edges: Edge[], name = '未命名工程'): DagDocument {
  const document = {
    format: FORMAT,
    schemaVersion: DAG_DOCUMENT_VERSION,
    name,
    updatedAt: new Date().toISOString(),
    nodes: nodes.map((node) => {
      const data = node.data;
      const source = data.ownSource;
      return {
        id: node.id,
        featureCode: data.featureCode,
        label: data.featureLabel,
        position: { x: node.position.x, y: node.position.y },
        prompt: data.prompt,
        count: data.count,
        ...(source && persistedUrl(source.cdnUrl) ? { ownSource: { assetId: source.assetId, cdnUrl: source.cdnUrl, mimeType: source.mimeType, name: source.name } } : {}),
        ...(typeof data.negativePrompt === 'string' ? { negativePrompt: data.negativePrompt } : {}),
        ...(typeof data.aspectRatio === 'string' ? { aspectRatio: data.aspectRatio } : {}),
        ...(typeof data.stylePreset === 'string' ? { stylePreset: data.stylePreset } : {}),
      };
    }),
    edges: edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
  };
  return parseDagDocument(JSON.stringify(document));
}

export function parseDagDocument(json: string): DagDocument {
  if (new TextEncoder().encode(json).byteLength > DAG_DOCUMENT_MAX_BYTES) throw new Error('工程文件超过 2 MB 限制');
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new Error('工程不是有效的 JSON 文件'); }
  if (!isRecord(raw) || raw.format !== FORMAT) throw new Error('这不是 Studio DAG 工程文件');
  if (raw.schemaVersion !== DAG_DOCUMENT_VERSION) throw new Error('工程版本不受支持，请使用当前版本导出的文件');
  const name = boundedString(raw.name, 120, '工程名称');
  const updatedAt = boundedString(raw.updatedAt, 64, '保存时间');
  if (Number.isNaN(Date.parse(updatedAt))) throw new Error('工程保存时间无效');
  if (!Array.isArray(raw.nodes) || raw.nodes.length > DAG_DOCUMENT_MAX_NODES) throw new Error(`工程最多支持 ${DAG_DOCUMENT_MAX_NODES} 个节点`);
  if (!Array.isArray(raw.edges) || raw.edges.length > DAG_DOCUMENT_MAX_EDGES) throw new Error(`工程最多支持 ${DAG_DOCUMENT_MAX_EDGES} 条连线`);
  const nodeIds = new Set<string>();
  const nodes: DocumentNode[] = raw.nodes.map((node, index) => {
    if (!isRecord(node)) throw new Error(`第 ${index + 1} 个节点格式无效`);
    const id = boundedString(node.id, 128, '节点 ID');
    if (nodeIds.has(id)) throw new Error('工程中存在重复的节点 ID');
    nodeIds.add(id);
    const meta = FEATURES.find((feature) => feature.code === node.featureCode);
    if (!meta) throw new Error(`第 ${index + 1} 个节点使用了不支持的能力`);
    if (!isRecord(node.position) || !['x', 'y'].every((axis) => typeof (node.position as Record<string, unknown>)[axis] === 'number' && Number.isFinite((node.position as Record<string, number>)[axis]) && Math.abs((node.position as Record<string, number>)[axis]) <= 1_000_000)) throw new Error('节点坐标无效');
    if (typeof node.count !== 'number' || !Number.isInteger(node.count) || node.count < 1 || node.count > 6) throw new Error('节点生成数量应在 1 到 6 之间');
    const result: DocumentNode = {
      id,
      featureCode: meta.code,
      label: boundedString(node.label, 240, '节点名称'),
      position: { x: node.position.x as number, y: node.position.y as number },
      prompt: boundedString(node.prompt, 30_000, '提示词', true),
      count: node.count,
    };
    if (node.ownSource !== undefined) {
      if (!isRecord(node.ownSource) || !persistedUrl(node.ownSource.cdnUrl)) throw new Error('参考图必须使用已上传的 HTTP(S) 地址');
      result.ownSource = {
        assetId: boundedString(node.ownSource.assetId, 256, '参考图 ID'),
        cdnUrl: node.ownSource.cdnUrl,
        mimeType: boundedString(node.ownSource.mimeType, 128, '参考图类型'),
        name: boundedString(node.ownSource.name, 1024, '参考图名称'),
      };
    }
    if (node.negativePrompt !== undefined) result.negativePrompt = boundedString(node.negativePrompt, 30_000, '负向提示词', true);
    if (node.aspectRatio !== undefined) result.aspectRatio = boundedString(node.aspectRatio, 32, '画幅比例');
    if (node.stylePreset !== undefined) result.stylePreset = boundedString(node.stylePreset, 120, '风格预设');
    return result;
  });
  const edgeIds = new Set<string>();
  const incoming = new Set<string>();
  const edges = raw.edges.map((edge) => {
    if (!isRecord(edge)) throw new Error('连线格式无效');
    const id = boundedString(edge.id, 300, '连线 ID');
    const source = boundedString(edge.source, 128, '连线来源');
    const target = boundedString(edge.target, 128, '连线目标');
    if (edgeIds.has(id)) throw new Error('工程中存在重复的连线 ID');
    if (!nodeIds.has(source) || !nodeIds.has(target)) throw new Error('连线引用了不存在的节点');
    if (source === target) throw new Error('节点不能连接自身');
    if (incoming.has(target)) throw new Error('同一节点只能连接一个上游输入');
    edgeIds.add(id);
    incoming.add(target);
    return { id, source, target };
  });
  return { format: FORMAT, schemaVersion: DAG_DOCUMENT_VERSION, name, updatedAt, nodes, edges };
}

export function restoreDagDocument(document: DagDocument): { nodes: ImageNode[]; edges: Edge[] } {
  return {
    nodes: document.nodes.map((node) => {
      const meta = FEATURES.find((feature) => feature.code === node.featureCode)!;
      return {
        id: node.id,
        type: 'image',
        position: { ...node.position },
        data: {
          featureCode: node.featureCode,
          featureLabel: node.label,
          category: meta.category as ImageNodeData['category'],
          prompt: node.prompt,
          count: node.count,
          ownSource: node.ownSource,
          acceptsSource: Boolean(meta.acceptsSource),
          hasUpstream: document.edges.some((edge) => edge.target === node.id),
          negativePrompt: node.negativePrompt,
          aspectRatio: node.aspectRatio,
          stylePreset: node.stylePreset,
        },
      };
    }),
    edges: document.edges.map((edge) => ({ ...edge, animated: true, style: { stroke: 'var(--brand-color)', strokeWidth: 1.5 } })),
  };
}

export function documentContentKey(document: DagDocument) {
  return JSON.stringify({ name: document.name, nodes: document.nodes, edges: document.edges });
}
