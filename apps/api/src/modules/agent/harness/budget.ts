export type HarnessResource = 'modelCalls' | 'delegations';
export type HarnessLimits = Readonly<Record<HarnessResource, number>>;

/** A turn and its child agents share this object. Reserve synchronously before dispatching any work. */
export class HarnessBudget {
  readonly #remaining: Record<HarnessResource, number>;

  constructor(limits: HarnessLimits) {
    for (const key of ['modelCalls', 'delegations'] as const) {
      if (!Number.isSafeInteger(limits[key]) || limits[key] < 0) {
        throw new RangeError(`Invalid harness budget for ${key}`);
      }
    }
    this.#remaining = { ...limits };
  }

  /** A synchronous dispatch checkpoint may cancel before a call starts. */
  tryConsume(resource: HarnessResource, checkpoint?: () => undefined): boolean {
    if (!Object.hasOwn(this.#remaining, resource) || this.#remaining[resource] <= 0) return false;
    this.#remaining[resource]--;
    try {
      checkpoint?.();
    } catch (error) {
      this.#remaining[resource]++;
      throw error;
    }
    return true;
  }

  remaining(): HarnessLimits {
    return Object.freeze({ ...this.#remaining });
  }
}
