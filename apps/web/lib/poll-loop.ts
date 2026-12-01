export type PollLoopScheduler = {
  set: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clear: (timer: ReturnType<typeof setTimeout>) => void;
};

const defaultScheduler: PollLoopScheduler = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (timer) => clearTimeout(timer),
};

/** A stoppable recursive poll loop that never overlaps its own task. */
export function createPollLoop(
  task: () => Promise<unknown>,
  intervalMs: number,
  scheduler: PollLoopScheduler = defaultScheduler,
  onError?: (error: unknown) => void,
) {
  let active = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    if (!active || running || timer !== null) return;
    timer = scheduler.set(() => {
      timer = null;
      void run();
    }, intervalMs);
  };

  const run = async () => {
    if (!active || running) return;
    running = true;
    try {
      await task();
    } catch (error) {
      if (active) onError?.(error);
    } finally {
      running = false;
      schedule();
    }
  };

  return {
    start() {
      if (active) return;
      active = true;
      schedule();
    },
    stop() {
      active = false;
      if (timer !== null) scheduler.clear(timer);
      timer = null;
    },
  };
}
