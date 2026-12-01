import { mergeTaskEditor } from './workstation-delivery';

export interface TaskPlanEditor {
  plan: string;
  goal: string;
}

export interface TaskPlanBaseline extends TaskPlanEditor {
  version: number;
}

export interface TaskPlanDraft {
  baseline: TaskPlanBaseline;
  local: TaskPlanEditor;
}

export interface TaskPlanDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = 'neptune.task-plan.draft.v1:';
const MAX_SERIALIZED_LENGTH = 120_000;

export function taskPlanDraftKey(identity: { tenantId: string; userId: string } | null, taskId: string): string | null {
  if (!identity?.tenantId.trim() || !identity.userId.trim() || !taskId.trim()) return null;
  return `${PREFIX}${encodeURIComponent(identity.tenantId)}:${encodeURIComponent(identity.userId)}:${encodeURIComponent(taskId)}`;
}

export function getTaskPlanDraftStorage(owner: { readonly sessionStorage: TaskPlanDraftStorage }): TaskPlanDraftStorage | null {
  try { return owner.sessionStorage; } catch { return null; }
}

function isEditor(value: unknown): value is TaskPlanEditor {
  if (!value || typeof value !== 'object') return false;
  const editor = value as Partial<TaskPlanEditor>;
  return typeof editor.plan === 'string' && editor.plan.length <= 16_000
    && typeof editor.goal === 'string' && editor.goal.length <= 12_000;
}

export function sameTaskPlan(left: TaskPlanEditor, right: TaskPlanEditor): boolean {
  return left.plan === right.plan && left.goal === right.goal;
}

export function readTaskPlanDraft(storage: TaskPlanDraftStorage | null, key: string | null): TaskPlanDraft | null {
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_SERIALIZED_LENGTH) return null;
    const draft = JSON.parse(raw) as Partial<TaskPlanDraft> | null;
    if (!draft || !isEditor(draft.local) || !isEditor(draft.baseline)
      || !Number.isSafeInteger(draft.baseline.version) || draft.baseline.version < 1) return null;
    if (sameTaskPlan(draft.local, draft.baseline)) return null;
    return {
      baseline: { plan: draft.baseline.plan, goal: draft.baseline.goal, version: draft.baseline.version },
      local: { plan: draft.local.plan, goal: draft.local.goal },
    };
  } catch { return null; }
}

export function clearTaskPlanDraft(storage: TaskPlanDraftStorage | null, key: string | null): void {
  if (!storage || !key) return;
  try { storage.removeItem(key); } catch { /* Storage may be disabled or full. */ }
}

export function writeTaskPlanDraft(storage: TaskPlanDraftStorage | null, key: string | null, draft: TaskPlanDraft): void {
  if (!storage || !key) return;
  if (sameTaskPlan(draft.local, draft.baseline)) { clearTaskPlanDraft(storage, key); return; }
  try { storage.setItem(key, JSON.stringify(draft)); } catch { /* Recovery is best effort. */ }
}

/** Recover local work, but require an explicit choice if its remote baseline moved. */
export function recoverTaskPlanDraft(draft: TaskPlanDraft, remote: TaskPlanBaseline): TaskPlanEditor & { conflict: boolean } {
  if (sameTaskPlan(draft.local, remote)) return { plan: remote.plan, goal: remote.goal, conflict: false };
  if (draft.baseline.version === remote.version && sameTaskPlan(draft.baseline, remote)) {
    return { ...draft.local, conflict: false };
  }
  return mergeTaskEditor(draft.baseline, draft.local, remote);
}
