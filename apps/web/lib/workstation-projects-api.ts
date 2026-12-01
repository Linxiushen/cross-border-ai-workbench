import { api, ApiError, getToken, request } from '@/lib/api';

export type TaskTemplateKey = 'product-suite' | 'listing-optimization' | 'operations-report' | 'custom';
export type TaskStatus = 'draft' | 'ready' | 'running' | 'review' | 'completed' | 'failed' | 'canceled';
export type ArtifactKind = 'markdown' | 'json' | 'canvas' | 'image';
export type ArtifactReview = 'pending' | 'approved' | 'changes_requested';
export interface TaskImageJobSummary {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled';
  featureCode: string;
  providerName: string | null;
  providerTaskId: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMsg: string | null;
  outputCount: number;
  archivedCount: number;
  canReconcile: boolean;
}
export interface TaskActivity {
  taskId: string;
  taskVersion: number;
  projectVersion: number;
  status: TaskStatus;
  error: string | null;
  updatedAt: string;
  hasActiveImages: boolean;
  imageJobs: TaskImageJobSummary[];
  hasMoreImageJobs: boolean;
}
export interface WorkstationProject {
  id: string;
  name: string;
  sku: string | null;
  brand: string | null;
  marketplace: string | null;
  language: string | null;
  facts: string;
  sourceAssetIds: string[];
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface WorkstationTask {
  id: string;
  projectId: string;
  title: string;
  goal: string;
  templateKey: TaskTemplateKey;
  mode: 'plan' | 'execute';
  status: TaskStatus;
  plan: string;
  planSource: 'template' | 'user';
  version: number;
  conversationId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface WorkstationArtifact {
  id: string;
  taskId: string;
  artifactKey: string;
  version: number;
  title: string;
  kind: ArtifactKind;
  content: unknown;
  sourceType: 'manual' | 'agent' | 'canvas' | 'image_job' | 'miaoda';
  sourceMessageId: string | null;
  sourceAssetIds: string[];
  reviewStatus: ArtifactReview;
  reviewNote: string | null;
  createdAt: string;
}
export type ProjectDetail = WorkstationProject & { tasks: WorkstationTask[] };
export type TaskDetail = WorkstationTask & {
  project: WorkstationProject;
  projectSnapshot?: Pick<WorkstationProject, 'name' | 'sku' | 'brand' | 'marketplace' | 'language' | 'facts' | 'sourceAssetIds' | 'version'> | null;
  artifacts: WorkstationArtifact[];
};
export type ProjectInput = Pick<WorkstationProject, 'name' | 'sku' | 'brand' | 'marketplace' | 'language' | 'facts' | 'sourceAssetIds'>;
export type TaskInput = Pick<WorkstationTask, 'title' | 'goal' | 'templateKey' | 'mode'>;
export type ArtifactInput = Pick<WorkstationArtifact, 'title' | 'kind' | 'content'> & {
  expectedVersion: number;
  sourceAssetIds?: string[];
  artifactKey?: string;
  baseVersion?: number;
};
export interface WorkstationAsset { id: string; cdnUrl: string | null; mimeType: string; filename?: string; moderationStatus?: string }
const base = '/workstation';
const projectPath = (id: string) => `${base}/projects/${encodeURIComponent(id)}`;
const taskPath = (id: string) => `${base}/tasks/${encodeURIComponent(id)}`;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** Export stays authenticated without putting access tokens in download URLs. */
async function exportTask(id: string, format: 'markdown' | 'json', signal?: AbortSignal): Promise<string> {
  const fetchExport = () => fetch(`/api/v1${taskPath(id)}/export?format=${format}`, {
    headers: { ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) }, signal,
  });
  let response = await fetchExport();
  if (response.status === 401) {
    await response.body?.cancel();
    await api.me(); // Uses the shared refresh lock and updates the token once.
    signal?.throwIfAborted();
    response = await fetchExport();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(response.status, body);
  }
  return response.text();
}

export const projectsApi = {
  listProjects: (signal?: AbortSignal) => request<WorkstationProject[]>(`${base}/projects`, { signal }),
  createProject: (body: ProjectInput) => request<WorkstationProject>(`${base}/projects`, json('POST', body)),
  getProject: (id: string, signal?: AbortSignal) => request<ProjectDetail>(projectPath(id), { signal }),
  updateProject: (id: string, body: Partial<ProjectInput> & { expectedVersion: number }) => request<WorkstationProject>(projectPath(id), json('PATCH', body)),
  listTasks: (signal?: AbortSignal) => request<TaskDetail[]>(`${base}/tasks`, { signal }),
  createTask: (projectId: string, body: TaskInput) => request<WorkstationTask>(`${projectPath(projectId)}/tasks`, json('POST', body)),
  getTask: (id: string, signal?: AbortSignal) => request<TaskDetail>(taskPath(id), { signal }),
  getTaskActivity: (id: string, signal?: AbortSignal) => request<TaskActivity>(`${taskPath(id)}/activity`, { signal }),
  reconcileImageJob: (id: string) => request<{ jobId: string; status: string; providerTaskId: string; resubmitted: boolean }>(`/image/jobs/${encodeURIComponent(id)}/reconcile`, { method: 'POST' }),
  updateTask: (id: string, body: { expectedVersion: number; title?: string; goal?: string; plan?: string }) => request<WorkstationTask>(taskPath(id), json('PATCH', body)),
  confirmPlan: (id: string, expectedVersion: number) => request<WorkstationTask>(`${taskPath(id)}/confirm-plan`, json('POST', { expectedVersion })),
  saveArtifact: (taskId: string, body: ArtifactInput) => request<WorkstationArtifact>(`${taskPath(taskId)}/artifacts`, json('POST', body)),
  reviewArtifact: (taskId: string, artifactId: string, body: { expectedVersion: number; decision: 'approved' | 'changes_requested'; note?: string }) => request<WorkstationTask>(`${taskPath(taskId)}/artifacts/${encodeURIComponent(artifactId)}/review`, json('POST', body)),
  getAsset: (id: string, signal?: AbortSignal) => request<WorkstationAsset>(`/assets/${encodeURIComponent(id)}`, { signal }),
  miaodaStatus: (signal?: AbortSignal) => request<{ configured: boolean; available: boolean; message: string }>('/workstation-apps/miaoda/status', { signal }),
  runMiaoda: (taskId: string, expectedVersion: number) => request<WorkstationArtifact>('/workstation-apps/miaoda/run', json('POST', { taskId, expectedVersion })),
  exportTask,
};
