/**
 * Typed workflow errors (Stream A).
 *
 * Every code that an action can fail with should be one of these — so retry
 * policy can allowlist/denylist, the DLQ can group failures, and try_catch
 * can route by error class.
 *
 * `non_retryable` is the special escape hatch: even if `retryOn` includes it,
 * the executor refuses to retry. Use for auth/validation errors.
 */
export type WorkflowErrorCode =
  | 'timeout'           // node exceeded its timeoutSec
  | 'rate_limited'      // upstream told us to back off (HTTP 429 etc.)
  | 'network'           // socket / DNS / TLS / fetch
  | 'upstream_5xx'      // external dependency 5xx
  | 'upstream_4xx'      // external dependency 4xx (usually non-retryable)
  | 'auth'              // auth/permission denied
  | 'validation'        // params didn't satisfy schema or contract
  | 'assertion'         // an `assert` node tripped its predicate
  | 'thrown'            // a `throw` node raised a user-defined error
  | 'subworkflow'       // a call_workflow child run failed
  | 'wait_timeout'      // wait_event token hit expiresAt
  | 'canceled'          // user canceled the run
  | 'non_retryable'     // umbrella for "do not retry"
  | 'internal';         // last-resort default

export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: WorkflowErrorCode,
    message: string,
    opts: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
    // Default retryability per code; explicit flag wins.
    this.retryable = opts.retryable ?? defaultRetryable(code);
    this.details = opts.details;
    if (opts.cause) (this as any).cause = opts.cause;
  }
}

function defaultRetryable(code: WorkflowErrorCode): boolean {
  switch (code) {
    case 'timeout':
    case 'rate_limited':
    case 'network':
    case 'upstream_5xx':
    case 'internal':
      return true;
    case 'upstream_4xx':
    case 'auth':
    case 'validation':
    case 'assertion':
    case 'thrown':
    case 'subworkflow':
    case 'wait_timeout':
    case 'canceled':
    case 'non_retryable':
    default:
      return false;
  }
}

/**
 * Convert any thrown value into a WorkflowError so retry policy + DLQ can
 * key on the code consistently. Best-effort sniff for HTTP status / Node
 * network error codes.
 */
export function normalizeError(err: unknown): WorkflowError {
  if (err instanceof WorkflowError) return err;
  const e = err as any;
  const msg = e?.message ?? String(err);
  // Direct timeout sniff (we throw "node timed out after Xs")
  if (typeof msg === 'string' && /timed out/i.test(msg)) {
    return new WorkflowError('timeout', msg, { cause: err });
  }
  // Axios-style status
  const status = e?.response?.status ?? e?.status;
  if (typeof status === 'number') {
    if (status === 429) return new WorkflowError('rate_limited', msg, { cause: err, details: { status } });
    if (status >= 500) return new WorkflowError('upstream_5xx', msg, { cause: err, details: { status } });
    if (status === 401 || status === 403) return new WorkflowError('auth', msg, { cause: err, details: { status } });
    if (status >= 400) return new WorkflowError('upstream_4xx', msg, { cause: err, details: { status } });
  }
  // Node network error codes
  if (typeof e?.code === 'string' && /ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|EPIPE/.test(e.code)) {
    return new WorkflowError('network', msg, { cause: err, details: { code: e.code } });
  }
  if (typeof msg === 'string' && /^assert(ion)?:/i.test(msg)) {
    return new WorkflowError('assertion', msg, { cause: err });
  }
  return new WorkflowError('internal', msg, { cause: err });
}

/** Used by try_catch to format a WorkflowError into JSON-safe scope data. */
export function serializeError(err: WorkflowError): Record<string, unknown> {
  return {
    code: err.code,
    message: err.message,
    retryable: err.retryable,
    details: err.details ?? null,
  };
}
