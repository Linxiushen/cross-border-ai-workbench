export type EvalRunLike = {
  id: string;
  status: 'running' | 'done' | 'failed';
};

function isTerminal(run: EvalRunLike) {
  return run.status === 'done' || run.status === 'failed';
}

/** A stale response must never move an already-terminal run back to running. */
export function mergeEvalRun<T extends EvalRunLike>(current: T, incoming: T): T {
  if (isTerminal(current) && incoming.status === 'running') return current;
  return { ...current, ...incoming };
}

/** Merge detail responses without changing the order of the current run list. */
export function mergeEvalRunUpdates<T extends EvalRunLike>(
  current: readonly T[],
  updates: readonly T[],
): T[] {
  const updatesById = new Map(updates.map((run) => [run.id, run]));
  const merged = current.map((run) => {
    const incoming = updatesById.get(run.id);
    if (!incoming) return run;
    updatesById.delete(run.id);
    return mergeEvalRun(run, incoming);
  });
  return [...merged, ...updatesById.values()];
}

/** Replace with the newest list snapshot while preserving monotonic status per run. */
export function mergeEvalRunSnapshot<T extends EvalRunLike>(
  current: readonly T[],
  snapshot: readonly T[],
): T[] {
  const currentById = new Map(current.map((run) => [run.id, run]));
  return snapshot.map((incoming) => {
    const existing = currentById.get(incoming.id);
    return existing ? mergeEvalRun(existing, incoming) : incoming;
  });
}
