'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  parseThemePreference,
  resolveThemePreference,
  THEME_STORAGE_KEY,
  themeScheme,
  type ThemeId,
  type ThemePreference,
} from '@/lib/themes';

interface AppearanceState {
  mode: ThemePreference;
  setMode: (mode: ThemePreference) => void;
  resolvedTheme: ThemeId;
  ready: boolean;
}

const AppearanceContext = createContext<AppearanceState | null>(null);

function readPreference(): ThemePreference {
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return 'system';
  }
  const preference = parseThemePreference(stored);
  if (stored !== null && stored !== preference) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // A readable but read-only store must still honor its saved preference.
    }
  }
  return preference;
}

function prefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function applyAppearance(preference: ThemePreference): ThemeId {
  const resolved = resolveThemePreference(preference, prefersDark());
  const root = document.documentElement;
  root.dataset.appearance = resolved;
  root.dataset.theme = themeScheme(resolved);
  root.style.colorScheme = themeScheme(resolved);
  return resolved;
}

/** Shared once at the root so every theme control reflects the same choice. */
export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemePreference>('system');
  const [resolvedTheme, setResolvedTheme] = useState<ThemeId>('studio');
  const [ready, setReady] = useState(false);
  const preferenceRef = useRef<ThemePreference>('system');

  const updateAppearance = useCallback((next: ThemePreference) => {
    preferenceRef.current = next;
    setModeState(next);
    setResolvedTheme(applyAppearance(next));
  }, []);

  const setMode = useCallback((next: ThemePreference) => {
    // Validate at the runtime boundary too: browser state may come from older clients.
    const preference = parseThemePreference(next);
    updateAppearance(preference);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // Restricted storage must not prevent an in-memory appearance change.
    }
  }, [updateAppearance]);

  useEffect(() => {
    updateAppearance(readPreference());
    setReady(true);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      try {
        if (event.storageArea && event.storageArea !== window.localStorage) return;
      } catch {
        return;
      }
      // Read the current value: delayed cross-tab events must not restore old preferences.
      updateAppearance(readPreference());
    };
    const onSystemChange = () => {
      if (preferenceRef.current === 'system') updateAppearance('system');
    };
    window.addEventListener('storage', onStorage);

    let media: MediaQueryList | undefined;
    try {
      media = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof media.addEventListener === 'function') media.addEventListener('change', onSystemChange);
      else media.addListener(onSystemChange);
    } catch {
      // Older or restricted webviews can still use explicit theme choices.
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      if (!media) return;
      if (typeof media.removeEventListener === 'function') media.removeEventListener('change', onSystemChange);
      else media.removeListener(onSystemChange);
    };
  }, [updateAppearance]);

  const value = useMemo(() => ({ mode, setMode, resolvedTheme, ready }), [mode, setMode, resolvedTheme, ready]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance(): AppearanceState {
  const context = useContext(AppearanceContext);
  if (!context) throw new Error('useTheme must be used within AppearanceProvider');
  return context;
}
