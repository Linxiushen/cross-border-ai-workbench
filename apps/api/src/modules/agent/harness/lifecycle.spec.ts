import { describe, expect, it } from 'vitest';
import { emitHarnessEvent, observeHarness, type HarnessEvent } from './lifecycle';

describe('harness lifecycle observers', () => {
  it('isolates throwing and rejected observers and preserves the control event for the next observer', async () => {
    const seen: HarnessEvent[] = [];
    const observer = observeHarness(
      (event) => { Object.assign(event, { step: 999 }); },
      async () => { throw new Error('telemetry offline'); },
      (event) => { seen.push(event); },
    );
    emitHarnessEvent(observer, { type: 'step_started', step: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([{ type: 'step_started', step: 1 }]);
    expect(Object.isFrozen(seen[0])).toBe(true);
  });
});
