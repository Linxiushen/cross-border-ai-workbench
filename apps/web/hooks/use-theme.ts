'use client';

import { useAppearance } from '@/components/appearance-provider';

export type { ThemeId, ThemeMode, ThemePreference } from '@/lib/themes';

export function useTheme() {
  return useAppearance();
}
