/** Request targets are untrusted and may carry authentication query parameters. */
export function requestPathForLog(url: string | undefined): string {
  try { return new URL(url ?? '/', 'http://localhost').pathname; }
  catch { return '/[invalid-request-target]'; }
}
