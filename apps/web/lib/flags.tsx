'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { FlagController, FlagControllerSnapshot } from './flag-controller';
import type { FlagMap, FlagResult } from './flag-cache';

export type { FlagResult } from './flag-cache';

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

type InternalCtx = Ctx & { register: (key: string) => void };

const FlagContext = createContext<Ctx>({ flags: {}, loading: false, refresh: async () => {} });

export function FlagsProvider({ children, initialKeys }: { children: React.ReactNode; initialKeys?: string[] }) {
  const [snapshot, setSnapshot] = useState<FlagControllerSnapshot>({ flags: {}, loading: false });
  const knownKeysRef = useRef(new Set(initialKeys ?? DEFAULT_KEYS));
  const controllerRef = useRef<FlagController | null>(null);
  const pendingRefreshRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void import('./flag-controller').then(({ createFlagController }) => {
      if (cancelled) return;
      const controller = createFlagController({
        initialKeys: Array.from(knownKeysRef.current),
        onSnapshot: setSnapshot,
      });
      controllerRef.current = controller;
      controller.start();
      if (pendingRefreshRef.current) {
        pendingRefreshRef.current = false;
        void controller.refresh();
      }
    }).catch((error) => console.warn('[flags] initialization failed', error));
    return () => {
      cancelled = true;
      controllerRef.current?.stop();
      controllerRef.current = null;
    };
  }, []);

  const refresh = useCallback(async (extraKeys?: string[]) => {
    if (extraKeys) for (const key of extraKeys) knownKeysRef.current.add(key);
    const controller = controllerRef.current;
    if (!controller) {
      pendingRefreshRef.current = true;
      return;
    }
    await controller.refresh(extraKeys);
  }, []);

  const register = useCallback((key: string) => {
    knownKeysRef.current.add(key);
    controllerRef.current?.register(key);
  }, []);

  const value = useMemo<InternalCtx>(
    () => ({ ...snapshot, refresh, register }),
    [snapshot, refresh, register],
  );

  return <FlagContext.Provider value={value}>{children}</FlagContext.Provider>;
}

export function useFlag(key: string): { enabled: boolean; variant: string; loading: boolean } {
  const ctx = useContext(FlagContext) as Partial<InternalCtx> & Ctx;
  const register = ctx.register;
  useEffect(() => {
    register?.(key);
  }, [key, register]);
  const flag: FlagResult | undefined = ctx.flags[key];
  return {
    enabled: flag?.enabled ?? false,
    variant: flag?.variant ?? 'off',
    loading: ctx.loading && !flag,
  };
}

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
