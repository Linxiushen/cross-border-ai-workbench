/** Zero-based steps. Events contain control metadata only, so observers can be shared across providers. */
export type HarnessEvent = Readonly<
  | { type: 'run_started'; maxSteps: number }
  | { type: 'step_started' | 'tools_started' | 'tools_finished'; step: number }
  | { type: 'step_finished'; step: number; decision: 'finish' | 'continue' | 'tools' }
  | { type: 'run_finished'; reason: 'finished' | 'max_steps' | 'budget_exhausted' | 'aborted' | 'error'; steps: number }
>;

/** Observers receive events in order. Their I/O never gates tool execution or changes a verdict. */
export type HarnessObserver = (event: HarnessEvent) => void | Promise<void>;

export function emitHarnessEvent(observer: HarnessObserver | undefined, event: HarnessEvent): void {
  if (!observer) return;
  try {
    const pending = observer(Object.freeze(event));
    if (pending) void Promise.resolve(pending).catch(() => {});
  } catch {
    // Telemetry failure must not interrupt or replay a tool call.
  }
}

export function observeHarness(...observers: HarnessObserver[]): HarnessObserver {
  return (event) => {
    for (const observer of observers) emitHarnessEvent(observer, event);
  };
}
