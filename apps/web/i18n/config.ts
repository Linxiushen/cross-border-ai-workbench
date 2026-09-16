export const LOCALES = ['zh', 'en'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'zh';

export function detectBrowserLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  const saved = localStorage.getItem('neptune.locale') as Locale | null;
  if (saved && LOCALES.includes(saved)) return saved;
  const nav = navigator.language?.toLowerCase() ?? '';
  if (nav.startsWith('zh')) return 'zh';
  if (nav.startsWith('en')) return 'en';
  return DEFAULT_LOCALE;
}

export function setLocale(locale: Locale) {
  if (typeof window !== 'undefined') localStorage.setItem('neptune.locale', locale);
}
