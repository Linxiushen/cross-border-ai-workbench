'use client';

import { useTheme, type ThemeMode } from '@/hooks/use-theme';

const ITEMS: { value: ThemeMode; label: string; glyph: string; title: string }[] = [
  { value: 'light', label: '浅', glyph: '☀', title: '浅色主题' },
  { value: 'system', label: '系统', glyph: '◐', title: '跟随系统' },
  { value: 'dark', label: '深', glyph: '☾', title: '深色主题' },
];

export function ThemeToggle() {
  const { mode, setMode } = useTheme();
  return (
    <div
      role="group"
      aria-label="主题切换"
      className="inline-flex items-center gap-0.5 rounded-md border border-cream-400/60 bg-white/60 p-0.5"
    >
      {ITEMS.map((it) => {
        const active = mode === it.value;
        return (
          <button
            key={it.value}
            onClick={() => setMode(it.value)}
            aria-pressed={active}
            title={it.title}
            className={`px-2 py-1 text-[12px] rounded-[5px] font-medium transition-colors ${
              active
                ? 'bg-ink-900 text-cream-50'
                : 'text-ink-500 hover:text-ink-900 hover:bg-cream-100'
            }`}
          >
            <span aria-hidden>{it.glyph}</span>
          </button>
        );
      })}
    </div>
  );
}
