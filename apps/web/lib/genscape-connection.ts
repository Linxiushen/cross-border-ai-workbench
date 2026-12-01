export type GenscapeConnection = {
  status: 'checking' | 'online' | 'offline';
  message: string;
};

export const checkingGenscape: GenscapeConnection = {
  status: 'checking',
  message: '正在检查 GenScape 服务…',
};

async function readConnection(signal: AbortSignal): Promise<GenscapeConnection> {
  const response = await fetch('/api/genscape/status', {
    cache: 'no-store', credentials: 'omit', signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('status-unavailable');
  const body = await response.json();
  if (body?.status !== 'online' && body?.status !== 'offline') throw new Error('invalid-status');
  const message = typeof body.message === 'string' && body.message.trim()
    ? body.message : body.status === 'online' ? 'GenScape 服务在线。' : '暂时无法连接 GenScape。';
  return { status: body.status, message };
}

/** Serial probes for one visible Studio page. A late response cannot restart a paused monitor. */
export function createGenscapeMonitor(url: string, hostOrigin: string, publish: (result: GenscapeConnection) => void) {
  let pending: AbortController | null = null;
  let nextCheck: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  // The server supplies a validated absolute HTTP(S) URL, or an empty string on a configuration error.
  const target = url ? new URL(url) : null;

  async function check(showChecking = false) {
    if (pending) return;
    clearTimeout(nextCheck);
    if (!target || target.origin === hostOrigin) {
      publish({ status: 'offline', message: 'GenScape 需要使用独立的服务地址，请检查部署配置后刷新页面。' });
      return;
    }
    if (showChecking) publish(checkingGenscape);
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    let result: GenscapeConnection;
    try {
      result = await readConnection(controller.signal);
    } catch {
      result = { status: 'offline', message: '暂时无法读取 GenScape 连接状态，正在自动重试。' };
    } finally {
      clearTimeout(timeout);
    }
    if (pending !== controller) return;
    pending = null;
    failures = result.status === 'online' ? 0 : Math.min(failures + 1, 5);
    const delay = failures ? Math.min(30_000, 2000 * 2 ** (failures - 1)) : 30_000;
    nextCheck = setTimeout(() => void check(), delay);
    publish(result);
  }

  return {
    check,
    pause() {
      clearTimeout(nextCheck);
      pending?.abort();
      pending = null;
    },
  };
}
