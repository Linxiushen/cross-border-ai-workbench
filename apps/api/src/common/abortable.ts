/** Race async work against cancellation without retaining its listener afterward.
 * The operation must also forward the signal to its I/O to stop external work. */
export function abortable<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve().then(operation);
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (error: unknown, value?: T, failed = false) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (failed) reject(error); else resolve(value as T);
    };
    const abort = () => finish(signal.reason ?? new Error('Operation canceled'), undefined, true);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    Promise.resolve().then(() => { signal.throwIfAborted(); return operation(); })
      .then((value) => finish(undefined, value), (error) => finish(error, undefined, true));
  });
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal?.reason ?? new Error('Operation canceled')); };
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  });
}
