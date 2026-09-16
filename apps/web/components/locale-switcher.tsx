'use client';

import { useLocaleControl } from '@/i18n/provider';

export function LocaleSwitcher() {
  const { locale, setLocale } = useLocaleControl();
  return (
    <div className="flex gap-1 text-[11px]">
      {(['zh', 'en'] as const).map((l) => (
        <button
          key={l}
          onClick={() => {
            setLocale(l);
            location.reload();
          }}
          className={`px-2 py-0.5 rounded ${
            locale === l ? 'bg-ink-900 text-cream-50' : 'text-ink-500 hover:text-ink-900'
          }`}
        >
          {l === 'zh' ? '中文' : 'EN'}
        </button>
      ))}
    </div>
  );
}
