'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken } from './api';

export type FlagResult = { enabled: boolean; variant: string; reason: string; flagKey: string };
type FlagMap = Record<string, FlagResult>;

const STORAGE_KEY = 'neptune.flags.v1';
const STORAGE_TTL_MS = 5 * 60_000; // 5 分钟本地缓存（避免每次 refresh 都打后端）

// 默认 key 列表 —— 首屏加载时拉这一批。新增 flag 只要在这里添加 key 即可被 SSR 友好预拉取。
const DEFAULT_KEYS = [
  'ui_new_agent_panel',
  'ui_show_pricing_banner',
  'ui_enable_experimental_charts',
  'agent_use_opus',
  'mobile_offline_mode',
  'experiment_homepage_hero',
];

type Ctx = {
  flags: FlagMap;
  loading: boolean;
  refresh: (extraKeys?: string[]) => Promise<void>;
};

const FlagContext = createContext<Ctx>({ flags: {}, loading: false, refresh: async () => {} });

export function FlagsProvider({ children, initialKeys }: { children: React.ReactNode; initialKeys?: string[] }) {
  const [flags, setFlags] = useState<FlagMap>(() => readStorage()?.flags ?? {});
  const [loading, setLoading] = useState(false);
  const knownKeys = useRef(new Set<string>(initialKeys ?? DEFAULT_KEYS));

  const fetchKeys = useCallback(async (keys: string[]) => {
    if (!keys.length) return;
    // 未登录就不拉 —— 拿不到 tenant context，且 evaluate 路由有 JwtAuthGuard
    if (typeof window !== 'undefined' && !getToken()) return;
    setLoading(true);
    try {
      const result = await api.evaluateFlags(keys);
      setFlags((prev) => {
        const next = { ...prev, ...result };
        writeStorage({ flags: next, savedAt: Date.now() });
        return next;
      });
    } catch (e) {
      // 评估失败：保留旧值，下次重试
      console.warn('[flags] evaluate failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  // 首屏拉取
  useEffect(() => {
    const cached = readStorage();
    const fresh = cached && Date.now() - cached.savedAt < STORAGE_TTL_MS;
    if (!fresh) {
      fetchKeys(Array.from(knownKeys.current));
    }
  }, [fetchKeys]);

  // 切窗回来 / 网络恢复时刷新一次
  useEffect(() => {
    const onFocus = () => {
      const cached = readStorage();
      if (!cached || Date.now() - cached.savedAt > STORAGE_TTL_MS) {
        fetchKeys(Array.from(knownKeys.current));
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [fetchKeys]);

  const refresh = useCallback(
    async (extra?: string[]) => {
      if (extra) for (const k of extra) knownKeys.current.add(k);
      await fetchKeys(Array.from(knownKeys.current));
    },
    [fetchKeys],
  );

  // 注册新 key —— useFlag 调用时如果是没见过的 key，会被加进来下次刷新拉
  const register = useCallback(
    (key: string) => {
      if (knownKeys.current.has(key)) return;
      knownKeys.current.add(key);
      // 立即懒加载这个 key，但 debounce 200ms 以便同帧多个 useFlag 合并
      scheduleLazyFetch(key, () => fetchKeys(Array.from(knownKeys.current)));
    },
    [fetchKeys],
  );

  const value = useMemo<Ctx & { register: (k: string) => void }>(
    () => ({ flags, loading, refresh, register }),
    [flags, loading, refresh, register],
  );

  return <FlagContext.Provider value={value as Ctx}>{children}</FlagContext.Provider>;
}

/**
 * useFlag — 单个 flag 评估
 * 第一次见到的 key 会自动注册到 provider，下一次 refresh 会一起拉。
 * 同一帧内多个 useFlag 调用合并成一次 HTTP 请求。
 */
export function useFlag(key: string): { enabled: boolean; variant: string; loading: boolean } {
  const ctx = useContext(FlagContext) as Ctx & { register?: (k: string) => void };
  useEffect(() => {
    ctx.register?.(key);
  }, [ctx, key]);
  const f = ctx.flags[key];
  return {
    enabled: f?.enabled ?? false,
    variant: f?.variant ?? 'off',
    loading: ctx.loading && !f,
  };
}

/** 用法: <FeatureGate flag="ui_new_agent_panel" fallback={<OldPanel/>}><NewPanel/></FeatureGate> */
export function FeatureGate({
  flag,
  children,
  fallback = null,
}: {
  flag: string;
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const { enabled } = useFlag(flag);
  return <>{enabled ? children : fallback}</>;
}

// ----- helpers -----

function readStorage(): { flags: FlagMap; savedAt: number } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStorage(payload: { flags: FlagMap; savedAt: number }) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* quota exceeded — ignore */
  }
}

// 同一帧 / 200ms 内多个新 key 合并一次 fetch
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleLazyFetch(_key: string, fn: () => void) {
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    fn();
  }, 200);
}
