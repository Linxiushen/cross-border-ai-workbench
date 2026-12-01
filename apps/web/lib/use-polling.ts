'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type PollingHandlers<T> = {
  onValue: (value: T) => void;
  onError: (error: unknown) => void;
  onLoadingChange: (loading: boolean) => void;
};

/** Single-flight coordinator shared by the hook and its deterministic contract tests. */
export function createPollingCoordinator<T>(fetcher: () => Promise<T>, handlers: PollingHandlers<T>) {
  let active = true;
  let running = false;
  let trailing = false;

  const run = async (notifyLoading: boolean) => {
    running = true;
    if (notifyLoading) handlers.onLoadingChange(true);
    try {
      const value = await fetcher();
      if (active) handlers.onValue(value);
    } catch (error) {
      if (active) handlers.onError(error);
    } finally {
      running = false;
      if (!active) return;
      if (trailing) {
        trailing = false;
        void run(false);
      } else {
        handlers.onLoadingChange(false);
      }
    }
  };

  return {
    trigger() {
      if (!active) return;
      if (running) {
        trailing = true;
        return;
      }
      void run(true);
    },
    stop() {
      active = false;
      trailing = false;
    },
  };
}

/**
 * Tiny polling hook — 不引 SWR/react-query 的依赖。
 *
 * 行为:
 *   - 挂载即 fetch
 *   - 每 intervalMs 触发一次
 *   - 标签页隐藏 / 网络离线 → 自动暂停
 *   - 标签页回来 / 网络恢复 → 立即 fetch
 *   - 调用 `refresh()` 手动触发
 *   - `enabled = false` 完全关闭轮询
 *
 * 适合 admin / dashboard 这种"打开就该活"的场景。
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  options: { intervalMs?: number; enabled?: boolean; deps?: any[] } = {},
): {
  data: T | null;
  error: Error | null;
  loading: boolean;
  lastUpdatedAt: Date | null;
  refresh: () => void;
} {
  const { intervalMs = 30_000, enabled = true, deps = [] } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const mountedRef = useRef(false);
  const coordinatorRef = useRef<ReturnType<typeof createPollingCoordinator<T>> | null>(null);

  const refresh = useCallback(() => {
    coordinatorRef.current?.trigger();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 启动 + 轮询
  useEffect(() => {
    setLoading(false);
    if (!enabled) {
      coordinatorRef.current = null;
      return;
    }

    const coordinator = createPollingCoordinator(
      () => fetcherRef.current(),
      {
        onValue(value) {
          if (!mountedRef.current) return;
          setData(value);
          setError(null);
          setLastUpdatedAt(new Date());
        },
        onError(cause) {
          if (!mountedRef.current) return;
          setError(cause instanceof Error ? cause : new Error(String(cause)));
        },
        onLoadingChange(nextLoading) {
          if (mountedRef.current) setLoading(nextLoading);
        },
      },
    );
    coordinatorRef.current = coordinator;
    let timer: ReturnType<typeof setInterval> | null = null;
    const canAutoPoll = () => !document.hidden && (typeof navigator === 'undefined' || navigator.onLine !== false);
    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      stopTimer();
      if (!canAutoPoll()) return;
      timer = setInterval(() => {
        if (!canAutoPoll()) {
          stopTimer();
          return;
        }
        coordinator.trigger();
      }, intervalMs);
    };

    if (canAutoPoll()) {
      coordinator.trigger();
      start();
    }

    const onVisibility = () => {
      if (canAutoPoll()) {
        coordinator.trigger();
        start();
      } else {
        stopTimer();
      }
    };
    const onOnline = () => {
      if (!canAutoPoll()) return;
      coordinator.trigger();
      start();
    };
    const onOffline = () => stopTimer();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      coordinator.stop();
      if (coordinatorRef.current === coordinator) coordinatorRef.current = null;
      stopTimer();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, intervalMs, ...deps]);

  return { data, error, loading, lastUpdatedAt, refresh };
}
