'use client';

import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '@/hooks/use-theme';
import { WORKSPACE_THEMES, type ThemeId } from '@/lib/themes';
import { Card } from '@/components/ui/primitives';

type WorkspaceTheme = (typeof WORKSPACE_THEMES)[number];

const THEME_NOTES: Record<ThemeId, string> = {
  studio: '柔和层次 · 轻盈材质',
  paper: '暖白纸感 · 专注阅读',
  graphite: '中性深灰 · 安静工作',
  ocean: '深海蓝调 · 清晰聚焦',
};

/** Preview colors deliberately stay fixed so themes can be compared side by side. */
function WorkspacePreview({ theme }: { theme: WorkspaceTheme }) {
  const [canvas, surface, ink, accent] = theme.swatches;

  return (
    <span
      aria-hidden="true"
      className="block overflow-hidden rounded-[16px] p-2.5"
      style={{ background: canvas, color: ink }}
    >
      <span className="flex h-[172px] overflow-hidden rounded-[10px] border" style={{ borderColor: `${ink}16` }}>
        <span className="flex w-16 shrink-0 flex-col gap-2 px-2 py-3 sm:w-20" style={{ background: canvas }}>
          <span className="mb-2 flex items-center gap-1.5">
            <span className="h-4 w-4 rounded-md" style={{ background: accent }} />
            <span className="h-1.5 w-7 rounded-full" style={{ background: ink, opacity: 0.7 }} />
          </span>
          {[true, false, false, false].map((active, index) => (
            <span key={index} className="flex h-5 items-center gap-1.5 rounded-full px-1.5" style={{ background: active ? surface : undefined }}>
              <span className="h-1.5 w-1.5 rounded-sm" style={{ background: active ? accent : ink, opacity: active ? 1 : 0.24 }} />
              <span className="h-1 w-6 rounded-full" style={{ background: ink, opacity: active ? 0.7 : 0.2 }} />
            </span>
          ))}
          <span className="mt-auto h-4 rounded-full" style={{ background: surface }} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col rounded-tl-[10px] p-3 text-left" style={{ background: surface }}>
          <span className="flex items-center gap-1.5 border-b pb-2" style={{ borderColor: `${ink}12` }}>
            <span className="h-1.5 w-12 rounded-full" style={{ background: ink, opacity: 0.36 }} />
            <span className="ml-auto h-3 w-3 rounded-full" style={{ background: accent, opacity: 0.4 }} />
          </span>
          <span className="mt-3 text-[10px] font-semibold leading-4">今天，想完成什么？</span>
          <span className="mt-1 h-1 w-24 max-w-full rounded-full" style={{ background: ink, opacity: 0.22 }} />
          <span className="mt-3 grid grid-cols-3 gap-1.5">
            {['Agent', '画布', '工具'].map((label, index) => (
              <span key={label} className="rounded-md p-2" style={{ background: index === 0 ? `${accent}22` : canvas }}>
                <span className="block h-2.5 w-2.5 rounded-sm" style={{ background: index === 0 ? accent : ink, opacity: index === 0 ? 0.9 : 0.3 }} />
                <span className="mt-2 block text-[8px] font-medium leading-none">{label}</span>
                <span className="mt-1.5 block h-1 w-4 rounded-full" style={{ background: ink, opacity: 0.2 }} />
              </span>
            ))}
          </span>
          <span className="mt-auto flex items-center gap-2 rounded-full px-2.5 py-1.5" style={{ background: canvas }}>
            <span className="h-1 w-14 rounded-full" style={{ background: ink, opacity: 0.28 }} />
            <span className="ml-auto h-3.5 w-3.5 rounded-full" style={{ background: accent }} />
          </span>
        </span>
      </span>
    </span>
  );
}

export function ThemePicker() {
  const { mode, setMode, resolvedTheme, ready } = useTheme();
  const current = WORKSPACE_THEMES.find((item) => item.id === resolvedTheme) ?? WORKSPACE_THEMES[0];

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2" role="group" aria-label="工作空间主题">
        {WORKSPACE_THEMES.map((theme) => {
          const selected = ready && mode === theme.id;
          const SchemeIcon = theme.scheme === 'dark' ? Moon : Sun;
          return (
            <button
              key={theme.id}
              type="button"
              disabled={!ready}
              aria-pressed={selected}
              aria-labelledby={`theme-name-${theme.id}`}
              aria-describedby={`theme-description-${theme.id}`}
              onClick={() => setMode(theme.id)}
              className={`material-card min-w-0 rounded-[24px] border p-3 text-left transition-[border-color,box-shadow] duration-150 hover:shadow-lift focus-visible:outline-none focus-visible:shadow-ringClaude disabled:cursor-wait ${selected ? 'border-claude-400 shadow-ringClaude' : 'border-cream-300/60'}`}
            >
              <WorkspacePreview theme={theme} />
              <span className="flex items-start justify-between gap-3 px-2 pb-2 pt-4">
                <span className="min-w-0">
                  <span id={`theme-name-${theme.id}`} className="block text-sm font-semibold text-ink-900">{theme.name}</span>
                  <span id={`theme-description-${theme.id}`} className="mt-1 block text-xs leading-5 text-ink-500">{theme.description}</span>
                </span>
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-ink-900 bg-ink-900 text-white' : 'border-cream-400 text-ink-400'}`}>
                  {selected ? <Check size={12} strokeWidth={2.5} aria-hidden /> : <SchemeIcon size={11} aria-hidden />}
                </span>
              </span>
              <span className="flex items-center gap-1.5 px-2 pb-2 pt-1">
                {theme.swatches.map((color, index) => <span key={`${color}-${index}`} className="h-3 w-3 rounded-full border border-ink-400/20" style={{ background: color }} />)}
                <span className="ml-1 text-[11px] text-ink-500">{THEME_NOTES[theme.id]}</span>
              </span>
            </button>
          );
        })}
      </div>

      <Card className="overflow-hidden">
        <button
          type="button"
          aria-pressed={ready && mode === 'system'}
          disabled={!ready}
          onClick={() => setMode('system')}
          className="flex min-h-[92px] w-full items-center gap-4 rounded-xl p-5 text-left hover:bg-cream-100 focus-visible:outline-none focus-visible:shadow-ringClaude disabled:cursor-wait sm:p-6"
        >
          <span className="material-inset flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-ink-600"><Monitor size={21} strokeWidth={1.6} aria-hidden /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-ink-900">跟随系统</span><span className="mt-1 block text-xs leading-5 text-ink-500">随设备的浅色、深色模式自动切换。</span></span>
          <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${ready && mode === 'system' ? 'border-ink-900 bg-ink-900 text-white' : 'border-cream-400'}`}>{ready && mode === 'system' && <Check size={12} strokeWidth={2.5} aria-hidden />}</span>
        </button>
      </Card>

      <p className="text-xs leading-6 text-ink-500" role="status" aria-live="polite">
        {ready ? <>已应用 <span className="font-medium text-ink-800">{current.name}</span>{mode === 'system' ? '，随系统自动切换。' : '，无需保存。'}</> : '正在读取当前设备的外观偏好…'}
      </p>
    </div>
  );
}
