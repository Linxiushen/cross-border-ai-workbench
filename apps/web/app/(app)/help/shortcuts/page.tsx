'use client';

import { useTranslations } from 'next-intl';
import { SHORTCUT_CATALOG, modKeyLabel } from '@/hooks/use-shortcuts';

/**
 * Read-only cheatsheet at /help/shortcuts. Mirrors the "?" modal so a
 * direct-link or bookmark works without relying on JS shortcuts.
 */
export default function ShortcutsHelpPage() {
  const t = useTranslations('help');
  const mod = modKeyLabel();

  return (
    <main className="px-6 sm:px-10 py-12 max-w-3xl mx-auto">
      <div className="mb-8">
        <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange mb-2">
          Help
        </div>
        <h1 className="font-sans text-2xl sm:text-[28px] sm:leading-9 text-ink-900 tracking-tightish font-semibold">{t('shortcutsTitle')}</h1>
        <p className="text-ink-500 mt-2 text-sm leading-relaxed">{t('pageSubtitle')}</p>
      </div>

      <div className="bg-white border border-cream-400 rounded-2xl overflow-hidden">
        {SHORTCUT_CATALOG.map((group, gi) => (
          <section key={group.group} className={gi === 0 ? '' : 'border-t border-cream-200'}>
            <div className="px-6 py-3 bg-cream-50/60 text-[10px] uppercase tracking-wider text-ink-500 font-medium">
              {t(`group.${group.group}`)}
            </div>
            <ul className="divide-y divide-cream-200">
              {group.items.map((it) => (
                <li key={it.descKey} className="px-6 py-3 flex items-center justify-between gap-4">
                  <span className="text-sm text-ink-800">{t(`key.${it.descKey}`)}</span>
                  <span className="flex items-center gap-1 shrink-0">
                    {it.keys.map((k, i) => (
                      <kbd
                        key={`${it.descKey}-${i}`}
                        className="px-2 py-1 text-[11px] font-mono bg-cream-100 border border-cream-400 rounded text-ink-700 shadow-soft"
                      >
                        {k === 'mod' ? mod : k}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <p className="mt-6 text-xs text-ink-500 leading-relaxed">
        {t('pageFooter')}
      </p>
    </main>
  );
}
