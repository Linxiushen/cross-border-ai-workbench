import { emitHarnessEvent, type HarnessObserver } from './lifecycle';
import type { HarnessBudget } from './budget';

export type HarnessStep<T> =
  | { kind: 'finish'; value: T }
  | { kind: 'continue' }
  | { kind: 'tools'; execute: () => Promise<void> };

export type HarnessOutcome<T> = { kind: 'finished'; value: T } | { kind: 'max_steps' };
const MAX_STEPS = 24;
const MAX_TOOLS_PER_STEP = 16;

/** One step is one model decision. Revisions and tool observations consume the
 * same finite budget. Adapters own wire messages, context projection and grants. */
export async function runAgentLoop<T>(options: {
  maxSteps: number;
  signal?: AbortSignal;
  onEvent?: HarnessObserver;
  /** Validate run input inside the lifecycle, after checking for queued cancellation. */
  initialize?: () => void;
  /** Prepare and validate context before charging or reporting a model decision. */
  prepareStep?: (index: number) => void | Promise<void>;
  /** Existing runtimes may continue managing their own dispatch budget. */
  modelBudget?: { shared: HarnessBudget; exhaustedValue: T };
  step: (index: number) => Promise<HarnessStep<T>>;
}): Promise<HarnessOutcome<T>> {
  const { maxSteps, signal, onEvent, step, prepareStep, modelBudget } = options;
  const limit = Number.isFinite(maxSteps) ? Math.max(0, Math.min(Math.floor(maxSteps), MAX_STEPS)) : 0;
  let steps = 0;
  const exhausted = (value: T): HarnessOutcome<T> => {
    emitHarnessEvent(onEvent, { type: 'run_finished', reason: 'budget_exhausted', steps });
    return { kind: 'finished', value };
  };
  emitHarnessEvent(onEvent, { type: 'run_started', maxSteps: limit });
  try {
    signal?.throwIfAborted();
    if (options.initialize) {
      options.initialize();
      signal?.throwIfAborted();
    }
    for (let index = 0; index < limit; index++) {
      if (modelBudget && modelBudget.shared.remaining().modelCalls === 0) return exhausted(modelBudget.exhaustedValue);
      if (prepareStep) {
        const pending = prepareStep(index);
        if (pending) await pending;
        signal?.throwIfAborted();
      }
      const start = (): undefined => {
        emitHarnessEvent(onEvent, { type: 'step_started', step: index });
        signal?.throwIfAborted();
      };
      if (modelBudget) {
        // Other sessions can spend the last call while projection is in flight.
        if (!modelBudget.shared.tryConsume('modelCalls', start)) return exhausted(modelBudget.exhaustedValue);
      } else {
        start();
      }
      steps++;
      const decision = await step(index);
      signal?.throwIfAborted();
      emitHarnessEvent(onEvent, { type: 'step_finished', step: index, decision: decision.kind });
      signal?.throwIfAborted();
      if (decision.kind === 'finish') {
        emitHarnessEvent(onEvent, { type: 'run_finished', reason: 'finished', steps });
        return { kind: 'finished', value: decision.value };
      }
      if (decision.kind === 'tools') {
        emitHarnessEvent(onEvent, { type: 'tools_started', step: index });
        signal?.throwIfAborted();
        await decision.execute();
        signal?.throwIfAborted();
        emitHarnessEvent(onEvent, { type: 'tools_finished', step: index });
        signal?.throwIfAborted();
      }
    }
    emitHarnessEvent(onEvent, { type: 'run_finished', reason: 'max_steps', steps });
    return { kind: 'max_steps' };
  } catch (error) {
    emitHarnessEvent(onEvent, { type: 'run_finished', reason: signal?.aborted ? 'aborted' : 'error', steps });
    throw error;
  }
}

export function validateToolBatch(calls: readonly { id: string }[]): boolean {
  if (!Array.isArray(calls) || calls.length > MAX_TOOLS_PER_STEP) return false;
  const ids = new Set<string>();
  for (const call of calls) {
    if (typeof call?.id !== 'string' || !call.id.trim() || ids.has(call.id)) return false;
    ids.add(call.id);
  }
  return true;
}

/** Reserve an entire batch in this conversation before the first tool is dispatched. */
export function reserveToolCallBatch(calls: readonly { id: string }[], seen: Set<string>): boolean {
  if (!validateToolBatch(calls) || calls.some(call => seen.has(call.id))) return false;
  for (const call of calls) seen.add(call.id);
  return true;
}

type ToolCall = { id: string };
export function runToolBatch<C extends ToolCall, R>(calls: readonly C[], mode: 'sequential', signal: AbortSignal | undefined, execute: (call: C) => Promise<R>): Promise<R[]>;
export function runToolBatch<C extends ToolCall, R>(calls: readonly C[], mode: 'parallel-settled', signal: AbortSignal | undefined, execute: (call: C) => Promise<R>): Promise<PromiseSettledResult<R>[]>;
export async function runToolBatch<C extends ToolCall, R>(
  calls: readonly C[], mode: 'sequential' | 'parallel-settled', signal: AbortSignal | undefined,
  execute: (call: C) => Promise<R>,
): Promise<R[] | PromiseSettledResult<R>[]> {
  signal?.throwIfAborted();
  if (!validateToolBatch(calls)) throw new Error('本轮工具调用数量超限或标识无效，工具未执行');
  if (mode === 'parallel-settled') {
    const results = await Promise.allSettled(calls.map(async call => {
      signal?.throwIfAborted();
      return execute(call);
    }));
    signal?.throwIfAborted();
    return results;
  }
  const results: R[] = [];
  for (const call of calls) {
    results.push(await execute(call));
    signal?.throwIfAborted();
  }
  return results;
}
