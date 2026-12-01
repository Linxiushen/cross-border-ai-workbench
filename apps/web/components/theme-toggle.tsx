'use client';

import Link from 'next/link';
import { Monitor, Palette } from 'lucide-react';
import { useTheme } from '@/hooks/use-theme';
import { WORKSPACE_THEMES } from '@/lib/themes';

/** A persistent, keyboard-accessible way to reach the full appearance picker. */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { mode, resolvedTheme, ready } = useTheme();
  const theme = WORKSPACE_THEMES.find((item) => item.id === resolvedTheme) ?? WORKSPACE_THEMES[0];
  const Icon = mode === 'system' ? Monitor : Palette;
  const current = ready ? `${mode === 'system' ? '跟随系统 · ' : ''}${theme.name}` : '外观与主题';

  return (
    <Link
      href="/settings/appearance"
      title={`外观与主题：${current}`}
      aria-label={`外观与主题：${current}`}
      className={`inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-full text-xs font-medium text-ink-600 hover:bg-cream-100 hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude ${compact ? 'w-10' : 'px-3'}`}
    >
      <Icon size={17} strokeWidth={1.7} aria-hidden />
      {!compact && <span>{ready ? theme.name : '外观'}</span>}
    </Link>
  );
}
