export interface DeliveryResourceState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  lastLoadedAt: number | null;
  failures: number;
  paused: boolean;
}

interface RefreshOptions<T> {
  load: (signal: AbortSignal) => Promise<T>;
  publish: (patch: Partial<DeliveryResourceState<T>>) => void;
  formatError: (error: unknown) => string;
  pollWhen?: (data: T) => boolean;
  retryWhileUnknown?: () => boolean;
  refreshOnResume?: boolean;
  visible?: boolean;
  intervalMs?: number;
  maxIntervalMs?: number;
  now?: () => number;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  unschedule?: (timer: ReturnType<typeof setTimeout>) => void;
}

/** A single request lane: automatic reads coalesce, writes can ask for one
 * trailing fresh read, and leaving the page fences every late callback. */
export function createDeliveryRefresh<T>(options: RefreshOptions<T>) {
  const schedule = options.schedule ?? setTimeout;
  const unschedule = options.unschedule ?? clearTimeout;
  const now = options.now ?? Date.now;
  let data: T | null = null;
  let failures = 0;
  let visible = options.visible ?? true;
  let disposed = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let active: Promise<T | null> | null = null;
  let trailing: Promise<T | null> | null = null;
  let initialDiscoveryUsed = false;

  const clearTimer = () => {
    if (timer !== null) unschedule(timer);
    timer = null;
  };
  const planNext = () => {
    clearTimer();
    if (disposed || !visible) return;
    if (data === null ? failures === 0 || !options.retryWhileUnknown?.() : !options.pollWhen?.(data)) return;
    const delay = Math.min(options.maxIntervalMs ?? 30000, (options.intervalMs ?? 4000) * 2 ** Math.min(failures, 4));
    timer = schedule(() => { timer = null; void refresh(false); }, delay);
  };
  const run = (): Promise<T | null> => {
    if (disposed || !visible) return Promise.resolve(null);
    clearTimer();
    const request = new AbortController();
    controller = request;
    options.publish({ loading: true, error: null });
    const promise = Promise.resolve().then(() => {
      request.signal.throwIfAborted();
      return options.load(request.signal);
    }).then((result) => {
      if (disposed || request.signal.aborted) return null;
      data = result;
      failures = 0;
      options.publish({ data, error: null, failures, lastLoadedAt: now() });
      return result;
    }).catch((error: unknown) => {
      if (disposed || request.signal.aborted) return null;
      failures++;
      options.publish({ error: options.formatError(error), failures });
      return null;
    }).finally(() => {
      if (active === promise) active = null;
      if (controller === request) controller = null;
      if (!disposed && !request.signal.aborted) {
        options.publish({ loading: false });
        planNext();
      }
    });
    active = promise;
    return promise;
  };
  function refresh(fresh = true): Promise<T | null> {
    if (disposed || !visible) return Promise.resolve(null);
    if (!active) return run();
    if (!fresh) return trailing ?? active;
    if (trailing) return trailing;
    const requestGeneration = generation;
    const pending = active.then(() => disposed || !visible || generation !== requestGeneration ? null : run());
    const tracked = pending.finally(() => { if (trailing === tracked) trailing = null; });
    trailing = tracked;
    return tracked;
  }
  return {
    refresh,
    discoverOnce() {
      if (initialDiscoveryUsed) return active ?? Promise.resolve(null);
      initialDiscoveryUsed = true;
      // A separately loaded snapshot may arrive after our first read failed.
      // Give it one discovery attempt; later failures keep the normal backoff.
      return data === null && failures > 0 ? refresh(false) : active ?? Promise.resolve(null);
    },
    setVisible(next: boolean) {
      if (disposed || visible === next) return;
      visible = next;
      options.publish({ paused: !visible });
      if (!visible) {
        generation++;
        clearTimer();
        controller?.abort();
        trailing = null;
        options.publish({ loading: false });
      } else if (options.refreshOnResume !== false || data === null) {
        // One fresh read also discovers work started in another tab.
        void refresh(true);
      }
    },
    dispose() {
      disposed = true;
      generation++;
      clearTimer();
      controller?.abort();
      trailing = null;
    },
  };
}
