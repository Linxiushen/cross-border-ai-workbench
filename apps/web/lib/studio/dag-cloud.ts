import type { CreateImageJobRequest } from '@linkfox/shared';
import type { ArtifactInput, TaskDetail, WorkstationArtifact } from '../workstation-projects-api';
import type { ApiAdapter } from './dag-runtime';
import type { DagDocument } from './dag-document';

export interface ImageProviderStatus {
  provider: string;
  demo: boolean;
  configured: boolean;
  detail?: string;
  features: string[];
}
export interface CanvasCheckpoint { taskId: string; expectedVersion: number; artifactId: string | null }

export function selectCanvasArtifact(artifacts: readonly WorkstationArtifact[], requestedId?: string | null): WorkstationArtifact | null {
  if (requestedId) {
    const selected = artifacts.find((artifact) => artifact.id === requestedId);
    if (!selected || selected.kind !== 'canvas') throw new Error('指定画布版本不存在或不属于此任务');
    return selected;
  }
  return artifacts.filter((artifact) => artifact.kind === 'canvas').sort((left, right) =>
    Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.version - left.version)[0] ?? null;
}

export function readLocalCanvasCheckpoint(value: unknown, taskId: string): CanvasCheckpoint | null {
  if (!value || typeof value !== 'object') return null;
  const checkpoint = value as Partial<CanvasCheckpoint>;
  const version = checkpoint.expectedVersion;
  if (checkpoint.taskId !== taskId || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return null;
  if (checkpoint.artifactId !== null && (typeof checkpoint.artifactId !== 'string' || !checkpoint.artifactId)) return null;
  return { taskId, expectedVersion: version, artifactId: checkpoint.artifactId };
}

export function readCanvasCheckpoint(value: unknown, task: TaskDetail): CanvasCheckpoint | null {
  const checkpoint = readLocalCanvasCheckpoint(value, task.id);
  if (checkpoint?.artifactId && !task.artifacts.some((artifact) =>
    artifact.id === checkpoint.artifactId && artifact.taskId === task.id && artifact.kind === 'canvas')) return null;
  return checkpoint;
}

export function canvasArtifactInput(document: DagDocument, task: TaskDetail, base: WorkstationArtifact | null, expectedVersion = task.version): ArtifactInput {
  if (task.status === 'running') throw new Error('Agent 任务执行中，请完成后再保存画布');
  if (base && (base.taskId !== task.id || base.kind !== 'canvas')) throw new Error('画布版本不属于当前任务');
  if (new TextEncoder().encode(JSON.stringify(document)).byteLength > 1024 * 1024) throw new Error('云端画布内容超过 1 MB；可继续导出本机工程');
  const ids = new Set<string>();
  for (const node of document.nodes) if (node.ownSource) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(node.ownSource.assetId)) throw new Error('请先将参考图上传到当前账号的素材库，再保存云端画布');
    ids.add(node.ownSource.assetId);
  }
  return { title: document.name, kind: 'canvas', content: document, expectedVersion, sourceAssetIds: [...ids], ...(base ? { artifactKey: base.artifactKey, baseVersion: base.version } : {}) };
}

/** Count belongs at the billing boundary as well as in provider inputs. */
export function canvasImageJobRequest(input: Parameters<ApiAdapter['createJob']>[0], taskId?: string | null): CreateImageJobRequest {
  const { featureCode, ...inputs } = input;
  return { featureCode, count: input.count, inputs, ...(taskId ? { taskId } : {}) };
}

export function taskGenerationBlocked(task: TaskDetail | null, provider: ImageProviderStatus | null): string | null {
  if (!task) return '任务尚未加载或当前账号无权访问';
  if (!['ready', 'running', 'review'].includes(task.status)) return '请先在交付任务中确认方案；已验收任务需先创建修订';
  if (!provider) return '图片供应商状态尚未确认';
  if (provider.demo || provider.provider === 'mock') return '当前为演示图片服务，任务出图需要配置真实供应商';
  if (!provider.configured) return provider.detail || '真实图片供应商尚未配置完成';
  return null;
}
