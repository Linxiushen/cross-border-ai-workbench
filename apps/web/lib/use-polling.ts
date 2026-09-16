'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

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
  // mounted ref 防止卸载后 setState
  const mountedRef = useRef(true);

  const doFetch = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetcherRef.current();
      if (!mountedRef.current) return;
      setData(r);
      setError(null);
      setLastUpdatedAt(new Date());
    } catch (e: any) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 启动 + 轮询
  useEffect(() => {
    if (!enabled) return;
    doFetch();
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      stop();
      timer = setInterval(() => {
        // 浏览器隐藏时不浪费 API 调用
        if (typeof document !== 'undefined' && document.hidden) return;
        doFetch();
      }, intervalMs);
    };
    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    start();

    const onVisibility = () => {
      if (!document.hidden) {
        doFetch();
        start();
      } else {
        stop();
      }
    };
    const onOnline = () => doFetch();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, intervalMs, doFetch, ...deps]);

  return { data, error, loading, lastUpdatedAt, refresh: doFetch };
}
