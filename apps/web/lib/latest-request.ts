export type LatestRequestTicket = {
  signal: AbortSignal;
};

export type LatestTaskOutcome<T> =
  | { status: 'applied'; value: T }
  | { status: 'stale' }
  | { status: 'failed'; error: unknown };

export type LatestTaskScheduler = {
  set: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clear: (timer: ReturnType<typeof setTimeout>) => void;
};

const defaultTaskScheduler: LatestTaskScheduler = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (timer) => clearTimeout(timer),
};

export function createLatestRequestGuard() {
  let activeController: AbortController | null = null;
  let currentTicket: LatestRequestTicket | null = null;

  return {
    begin(): LatestRequestTicket {
      activeController?.abort();
      activeController = new AbortController();
      currentTicket = { signal: activeController.signal };
      return currentTicket;
    },
    cancel() {
      activeController?.abort();
      activeController = null;
      currentTicket = null;
    },
    finish(ticket: LatestRequestTicket) {
      if (ticket === currentTicket) activeController = null;
    },
    isCurrent(ticket: LatestRequestTicket) {
      return ticket === currentTicket && !ticket.signal.aborted;
    },
  };
}

export function isAbortError(error: unknown) {
  return Boolean(error) && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError';
}

/** Coordinates debounced and immediate work so only the newest input can publish. */
export function createLatestTaskRunner<Input, Output>(
  task: (input: Input, signal: AbortSignal) => Promise<Output>,
  onValue: (value: Output) => void,
  scheduler: LatestTaskScheduler = defaultTaskScheduler,
) {
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const invalidate = () => {
    generation += 1;
    activeController?.abort();
    activeController = null;
    if (timer !== null) scheduler.clear(timer);
    timer = null;
    return generation;
  };

  const execute = async (input: Input, issuedGeneration: number): Promise<LatestTaskOutcome<Output>> => {
    if (issuedGeneration !== generation) return { status: 'stale' };
    const controller = new AbortController();
    activeController = controller;
    try {
      const value = await task(input, controller.signal);
      if (issuedGeneration !== generation || controller.signal.aborted) return { status: 'stale' };
      onValue(value);
      return { status: 'applied', value };
    } catch (error) {
      if (issuedGeneration !== generation || controller.signal.aborted || isAbortError(error)) {
        return { status: 'stale' };
      }
      return { status: 'failed', error };
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  return {
    schedule(input: Input, delayMs: number) {
      const issuedGeneration = invalidate();
      timer = scheduler.set(() => {
        timer = null;
        void execute(input, issuedGeneration);
      }, delayMs);
    },
    run(input: Input) {
      const issuedGeneration = invalidate();
      return execute(input, issuedGeneration);
    },
    cancel() {
      invalidate();
    },
  };
}
