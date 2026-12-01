'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AUTH_CHANGE_EVENT, getToken } from '@/lib/api';
import { decodeFlagIdentity } from '@/lib/flag-session';
import {
  clearTaskPlanDraft, getTaskPlanDraftStorage, readTaskPlanDraft, recoverTaskPlanDraft,
  sameTaskPlan, taskPlanDraftKey, writeTaskPlanDraft,
  type TaskPlanBaseline, type TaskPlanDraftStorage, type TaskPlanEditor,
} from '@/lib/task-plan-draft';

function currentKey(taskId: string): string | null {
  try { return taskPlanDraftKey(decodeFlagIdentity(getToken()), taskId); }
  catch { return null; }
}

/** Session-only recovery; it never saves a plan to the server or to another account. */
export function useTaskPlanDraft(
  taskId: string,
  remote: TaskPlanBaseline,
  local: TaskPlanEditor,
  restore: (editor: TaskPlanEditor & { conflict: boolean }) => void,
) {
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const latest = useRef({ remote, local, restore });
  latest.current = { remote, local, restore };
  const baseline = useRef(remote);
  const clearedLocal = useRef<TaskPlanEditor | null>(null);
  const scope = useRef<{ key: string; storage: TaskPlanDraftStorage } | null>(null);

  useEffect(() => {
    const key = currentKey(taskId);
    const storage = getTaskPlanDraftStorage(window);
    baseline.current = latest.current.remote;
    scope.current = key && storage ? { key, storage } : null;
    const draft = readTaskPlanDraft(storage, key);
    if (draft) {
      const recovered = recoverTaskPlanDraft(draft, latest.current.remote);
      const dirty = !sameTaskPlan(recovered, latest.current.remote);
      baseline.current = dirty ? draft.baseline : latest.current.remote;
      latest.current.restore(recovered);
      setRestored(dirty);
    }
    setReady(true);
    const onSessionChange = () => {
      // An account switch must not copy a mounted account's inputs into the new scope.
      if (currentKey(taskId) !== scope.current?.key) {
        scope.current = null;
        setReady(false);
        setRestored(false);
      }
    };
    window.addEventListener(AUTH_CHANGE_EVENT, onSessionChange);
    window.addEventListener('storage', onSessionChange);
    return () => {
      scope.current = null;
      window.removeEventListener(AUTH_CHANGE_EVENT, onSessionChange);
      window.removeEventListener('storage', onSessionChange);
    };
  }, [taskId]);

  useEffect(() => {
    const active = scope.current;
    if (!ready || !active || active.key !== currentKey(taskId)) return;
    // Keep the original baseline while dirty, including across remote refreshes.
    if (sameTaskPlan(local, remote)) {
      baseline.current = remote;
      setRestored(false);
    }
    if (clearedLocal.current && sameTaskPlan(local, clearedLocal.current)) return;
    clearedLocal.current = null;
    writeTaskPlanDraft(active.storage, active.key, { baseline: baseline.current, local });
  }, [ready, taskId, local.plan, local.goal, remote.plan, remote.goal, remote.version]);

  const clearCheckpoint = useCallback((next?: TaskPlanBaseline) => {
    baseline.current = next ?? latest.current.remote;
    clearedLocal.current = latest.current.local;
    const active = scope.current;
    if (active) clearTaskPlanDraft(active.storage, active.key);
    setRestored(false);
  }, []);

  return { restored, clearCheckpoint };
}
