/**
 * Stream A unit tests for executor durability features.
 *
 * We don't spin up the real PrismaService here — instead we wire fake services
 * and test the pure logic of: retry policy decisions, normalized error sniffing,
 * and signal-bus drain semantics. Full integration is covered by e2e tests.
 */
import { describe, it, expect } from 'vitest';
import { decideRetry, resolvePolicy, computeBackoff } from './retry/retry-policy';
import { WorkflowError, normalizeError, serializeError } from './retry/errors';
import type { WorkflowNode } from './types';

function node(overrides: Partial<WorkflowNode> = {}): WorkflowNode {
  return { id: 'n1', type: 'noop', params: {}, ...overrides };
}

describe('retry/errors — normalizeError', () => {
  it('wraps WorkflowError unchanged', () => {
    const e = new WorkflowError('rate_limited', 'slow down');
    expect(normalizeError(e)).toBe(e);
  });
  it('detects timeout message', () => {
    const e = normalizeError(new Error('node timed out after 5s'));
    expect(e.code).toBe('timeout');
    expect(e.retryable).toBe(true);
  });
  it('reads axios-like status 429 as rate_limited (retryable)', () => {
    const raw: any = new Error('rate limited');
    (raw as any).response = { status: 429 };
    const e = normalizeError(raw);
    expect(e.code).toBe('rate_limited');
    expect(e.retryable).toBe(true);
  });
  it('reads axios-like status 503 as upstream_5xx (retryable)', () => {
    const raw: any = new Error('boom');
    raw.status = 503;
    const e = normalizeError(raw);
    expect(e.code).toBe('upstream_5xx');
    expect(e.retryable).toBe(true);
  });
  it('reads axios-like status 400 as upstream_4xx (non-retryable by default)', () => {
    const raw: any = new Error('bad');
    raw.status = 400;
    const e = normalizeError(raw);
    expect(e.code).toBe('upstream_4xx');
    expect(e.retryable).toBe(false);
  });
  it('reads 403 as auth', () => {
    const raw: any = new Error('forbidden');
    raw.status = 403;
    expect(normalizeError(raw).code).toBe('auth');
  });
  it('detects ECONNREFUSED as network', () => {
    const raw: any = new Error('refused');
    raw.code = 'ECONNREFUSED';
    expect(normalizeError(raw).code).toBe('network');
  });
  it('serializes a WorkflowError to a plain JSON payload', () => {
    const e = new WorkflowError('thrown', 'nope', { details: { x: 1 } });
    expect(serializeError(e)).toEqual({
      code: 'thrown', message: 'nope', retryable: false, details: { x: 1 },
    });
  });
});

describe('retry/retry-policy — resolvePolicy legacy compat', () => {
  it('translates retries:3 to maxAttempts:4 with exponential backoff', () => {
    const p = resolvePolicy(node({ retries: 3 }));
    expect(p.maxAttempts).toBe(4);
    expect(p.backoff).toBe('exponential');
    expect(p.baseDelayMs).toBe(1000);
    expect(p.maxDelayMs).toBe(30_000);
  });
  it('retryPolicy wins when both are set', () => {
    const p = resolvePolicy(node({ retries: 99, retryPolicy: { maxAttempts: 2, backoff: 'fixed' } }));
    expect(p.maxAttempts).toBe(2);
    expect(p.backoff).toBe('fixed');
  });
  it('no retries → maxAttempts 1', () => {
    expect(resolvePolicy(node()).maxAttempts).toBe(1);
  });
});

describe('retry/retry-policy — decideRetry', () => {
  it('first attempt of retryable error → retry', () => {
    const d = decideRetry(1, new WorkflowError('timeout', 'x'), node({ retryPolicy: { maxAttempts: 3 } }));
    expect(d.retry).toBe(true);
    expect(d.delayMs).toBeGreaterThanOrEqual(0);
  });
  it('attempt = maxAttempts → stop', () => {
    const d = decideRetry(3, new WorkflowError('timeout', 'x'), node({ retryPolicy: { maxAttempts: 3 } }));
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/max attempts/i);
  });
  it('non_retryable code is never retried even if retryOn lists it', () => {
    const d = decideRetry(1, new WorkflowError('non_retryable', 'x'), node({ retryPolicy: { maxAttempts: 5, retryOn: ['non_retryable'] } }));
    expect(d.retry).toBe(false);
  });
  it('canceled is never retried', () => {
    const d = decideRetry(1, new WorkflowError('canceled', 'x'), node({ retryPolicy: { maxAttempts: 5 } }));
    expect(d.retry).toBe(false);
  });
  it('retryUnless trumps retryOn', () => {
    const d = decideRetry(1, new WorkflowError('rate_limited', 'x'), node({
      retryPolicy: { maxAttempts: 5, retryOn: ['rate_limited'], retryUnless: ['rate_limited'] },
    }));
    expect(d.retry).toBe(false);
  });
  it('retryOn allowlist excludes other codes', () => {
    const d = decideRetry(1, new WorkflowError('rate_limited', 'x'), node({
      retryPolicy: { maxAttempts: 5, retryOn: ['network'] },
    }));
    expect(d.retry).toBe(false);
  });
  it('non-retryable-by-default error is not retried without an explicit allowlist', () => {
    const d = decideRetry(1, new WorkflowError('validation', 'bad'), node({ retryPolicy: { maxAttempts: 5 } }));
    expect(d.retry).toBe(false);
  });
});

describe('retry/retry-policy — computeBackoff', () => {
  it('exponential doubles each attempt', () => {
    const p = resolvePolicy(node({ retryPolicy: { maxAttempts: 5, baseDelayMs: 100, maxDelayMs: 10_000 } }));
    expect(computeBackoff(p, 1)).toBe(100);
    expect(computeBackoff(p, 2)).toBe(200);
    expect(computeBackoff(p, 3)).toBe(400);
  });
  it('fixed returns baseDelay regardless of attempt', () => {
    const p = resolvePolicy(node({ retryPolicy: { maxAttempts: 5, backoff: 'fixed', baseDelayMs: 500 } }));
    expect(computeBackoff(p, 1)).toBe(500);
    expect(computeBackoff(p, 4)).toBe(500);
  });
  it('none returns 0', () => {
    const p = resolvePolicy(node({ retryPolicy: { maxAttempts: 5, backoff: 'none', baseDelayMs: 999 } }));
    expect(computeBackoff(p, 3)).toBe(0);
  });
  it('respects maxDelayMs ceiling', () => {
    const p = resolvePolicy(node({ retryPolicy: { maxAttempts: 99, baseDelayMs: 1000, maxDelayMs: 5000 } }));
    expect(computeBackoff(p, 10)).toBe(5000);
  });
});

describe('WorkflowError defaults', () => {
  it.each([
    ['timeout', true],
    ['rate_limited', true],
    ['network', true],
    ['upstream_5xx', true],
    ['internal', true],
    ['upstream_4xx', false],
    ['auth', false],
    ['validation', false],
    ['assertion', false],
    ['thrown', false],
    ['canceled', false],
    ['non_retryable', false],
  ] as const)('code %s default retryable %s', (code, expected) => {
    expect(new WorkflowError(code, 'x').retryable).toBe(expected);
  });
});
