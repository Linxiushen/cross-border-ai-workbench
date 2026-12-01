export const WORKSPACE_THEMES = [
  {
    id: 'studio',
    name: '柔雾工作室',
    description: '柔和浅色与细腻材质，让灵感自在流动。',
    scheme: 'light',
    swatches: ['#f7f5f8', '#ffffff', '#232126', '#8a76ae'],
  },
  {
    id: 'paper',
    name: '暖纸',
    description: '温暖纸感与沉静墨色，适合专注阅读与创作。',
    scheme: 'light',
    swatches: ['#f5efe4', '#fffcf5', '#3c332b', '#b77b53'],
  },
  {
    id: 'graphite',
    name: '石墨',
    description: '克制深灰与清晰层次，打造沉浸式工作空间。',
    scheme: 'dark',
    swatches: ['#16171b', '#22242a', '#f1f2f5', '#b7a7dd'],
  },
  {
    id: 'ocean',
    name: '深海',
    description: '深邃海蓝搭配柔亮青色，陪伴每一次深入探索。',
    scheme: 'dark',
    swatches: ['#0c1b27', '#132b3c', '#e5f3f9', '#79c7d8'],
  },
] as const;

export type ThemeId = (typeof WORKSPACE_THEMES)[number]['id'];
export type ThemePreference = ThemeId | 'system';
/** Kept for existing consumers of useTheme. */
export type ThemeMode = ThemePreference;

export const THEME_STORAGE_KEY = 'neptune:theme';

/** Accept only supported values, including the previous two-theme preference. */
export function parseThemePreference(value: unknown): ThemePreference {
  if (value === 'light') return 'studio';
  if (value === 'dark') return 'graphite';
  if (value === 'system') return 'system';
  return WORKSPACE_THEMES.some((theme) => theme.id === value) ? (value as ThemeId) : 'system';
}

export function resolveThemePreference(preference: ThemePreference, prefersDark: boolean): ThemeId {
  return preference === 'system' ? (prefersDark ? 'graphite' : 'studio') : preference;
}

export function themeScheme(themeId: ThemeId): 'light' | 'dark' {
  return themeId === 'graphite' || themeId === 'ocean' ? 'dark' : 'light';
}

/**
 * Runs before the first paint. Its contents are fixed application code; storage
 * values are validated and never interpolated into HTML, CSS, or JavaScript.
 * Keep its accepted values and legacy migration aligned with the parser above.
 */
export const THEME_INITIALIZATION_SCRIPT = `(function(){var p='system';try{var v=localStorage.getItem('neptune:theme');if(v==='light')p='studio';else if(v==='dark')p='graphite';else if(v==='studio'||v==='paper'||v==='graphite'||v==='ocean'||v==='system')p=v;if(v!==null&&v!==p)localStorage.setItem('neptune:theme',p)}catch(e){}var dark=false;try{dark=window.matchMedia('(prefers-color-scheme: dark)').matches}catch(e){}var t=p==='system'?(dark?'graphite':'studio'):p;var s=t==='graphite'||t==='ocean'?'dark':'light';var r=document.documentElement;r.dataset.appearance=t;r.dataset.theme=s;r.style.colorScheme=s})();`;
