/**
 * Retry policy engine (Stream A).
 *
 * Translates a `WorkflowNode.retryPolicy` + the typed `WorkflowError` from the
 * last failed attempt into a concrete decision: stop or wait N ms then retry.
 *
 * Backwards compatible with legacy `node.retries` shorthand:
 *   retries: 3   ↔   { maxAttempts: 4, backoff: 'exponential', baseDelayMs: 1000, maxDelayMs: 30000 }
 *
 * Eligibility:
 *   - error.code === 'non_retryable' → never retry.
 *   - error.code === 'canceled'      → never retry (the user asked to stop).
 *   - retryUnless contains code      → don't retry.
 *   - retryOn is set and missing code → don't retry.
 *   - otherwise honor error.retryable.
 */

import type { RetryPolicy, WorkflowNode } from '../types';
import type { WorkflowError } from './errors';

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
  /** Attempt number to record for the NEXT try (1-indexed). */
  nextAttempt: number;
  reason: string;
}

/** Resolve effective policy from the node's `retryPolicy` (preferred) or legacy `retries`. */
export function resolvePolicy(node: WorkflowNode): Required<RetryPolicy> {
  const p = node.retryPolicy ?? {};
  const legacyAttempts = typeof node.retries === 'number' ? Math.max(0, node.retries) + 1 : undefined;
  return {
    maxAttempts: Math.max(1, p.maxAttempts ?? legacyAttempts ?? 1),
    backoff:     p.backoff ?? 'exponential',
    baseDelayMs: Math.max(0, p.baseDelayMs ?? 1000),
    maxDelayMs:  Math.max(0, p.maxDelayMs ?? 30_000),
    jitterMs:    Math.max(0, p.jitterMs ?? 0),
    retryOn:     p.retryOn ?? [],
    retryUnless: p.retryUnless ?? [],
  };
}

export function decideRetry(
  attempt: number,
  err: WorkflowError,
  node: WorkflowNode,
): RetryDecision {
  const policy = resolvePolicy(node);

  if (attempt >= policy.maxAttempts) {
    return { retry: false, delayMs: 0, nextAttempt: attempt + 1, reason: 'max attempts reached' };
  }
  if (err.code === 'non_retryable' || err.code === 'canceled') {
    return { retry: false, delayMs: 0, nextAttempt: attempt + 1, reason: `error code ${err.code} is non-retryable` };
  }
  if (policy.retryUnless.includes(err.code)) {
    return { retry: false, delayMs: 0, nextAttempt: attempt + 1, reason: `${err.code} excluded by retryUnless` };
  }
  if (policy.retryOn.length > 0 && !policy.retryOn.includes(err.code)) {
    return { retry: false, delayMs: 0, nextAttempt: attempt + 1, reason: `${err.code} not in retryOn allowlist` };
  }
  if (!err.retryable) {
    return { retry: false, delayMs: 0, nextAttempt: attempt + 1, reason: `error marked non-retryable` };
  }

  const delayMs = computeBackoff(policy, attempt);
  return { retry: true, delayMs, nextAttempt: attempt + 1, reason: `${policy.backoff} backoff` };
}

export function computeBackoff(policy: Required<RetryPolicy>, attempt: number): number {
  let base: number;
  switch (policy.backoff) {
    case 'none':
      base = 0; break;
    case 'fixed':
      base = policy.baseDelayMs; break;
    case 'exponential':
    default:
      base = policy.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
      break;
  }
  const jitter = policy.jitterMs > 0 ? Math.floor(Math.random() * policy.jitterMs) : 0;
  return Math.min(base + jitter, policy.maxDelayMs);
}
