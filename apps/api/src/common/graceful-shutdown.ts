import type { Server } from 'node:http';

interface ShutdownOptions {
  beforeClose?: () => Promise<unknown>;
  close: () => Promise<unknown>;
  flushTracing: () => Promise<unknown>;
  timeoutMs?: number;
  exit?: (code: number) => unknown;
  log?: (message: string) => unknown;
}

/** Every peer drain must settle before final persistence or database teardown. */
export async function drainShutdownHooks(
  drains: Array<() => Promise<unknown>>,
  finalPersistence: () => Promise<unknown>,
): Promise<void> {
  const results = await Promise.allSettled(drains.map(drain => Promise.resolve().then(drain)));
  const final = await Promise.allSettled([Promise.resolve().then(finalPersistence)]);
  if ([...results, ...final].some(result => result.status === 'rejected')) {
    throw new Error('One or more shutdown drains failed');
  }
}

/** Coalesce signals; preserve the full deadline even when a hook never settles. */
export function createGracefulShutdown(options: ShutdownOptions) {
  let pending: Promise<void> | undefined;
  let stopping = false;
  let exited = false;
  const exit = (code: number) => {
    if (exited) return;
    exited = true;
    (options.exit ?? process.exit)(code);
  };
  const run = (signal = 'SIGTERM'): Promise<void> => {
    if (pending) return pending;
    stopping = true;
    options.log?.(`Graceful shutdown started (${signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM'}).`);
    const timer = setTimeout(() => {
      options.log?.('Graceful shutdown deadline exceeded; exiting with unfinished work.');
      exit(1);
    }, options.timeoutMs ?? 25_000);
    pending = Promise.resolve().then(async () => {
      let failed = false;
      for (const step of [options.beforeClose, options.close, options.flushTracing]) {
        if (!step || exited) continue;
        try { await step(); }
        catch { failed = true; options.log?.('A shutdown hook failed; remaining cleanup will still run.'); }
      }
      clearTimeout(timer);
      exit(failed ? 1 : 0);
    });
    return pending;
  };
  return { run, isStopping: () => stopping };
}

/** Stop new HTTP connections, then cancel long streams after a short drain window. */
export async function quiesceHttpServer(server: Server, graceMs = 5_000): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve) => {
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => { server.closeAllConnections?.(); setImmediate(finish); }, graceMs);
    server.close(finish);
    server.closeIdleConnections?.();
  });
}
