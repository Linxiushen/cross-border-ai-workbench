'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { SHORTCUT_CATALOG, modKeyLabel } from '@/hooks/use-shortcuts';

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * "?" key opens this read-only cheatsheet. Mirrors the catalog used by
 * /help/shortcuts so the two never drift.
 */
export function ShortcutHelpModal({ open, onClose }: Props) {
  const t = useTranslations('help');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const mod = modKeyLabel();

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center pt-24 px-4 bg-ink-900/40 backdrop-blur-sm animate-fade-up"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('shortcutsTitle')}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white border border-cream-400 rounded-2xl shadow-lift overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-cream-200 flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase tracking-eyebrow font-medium text-claude-orange">
              Shortcuts
            </div>
            <h2 className="font-serif text-lg text-ink-900 tracking-tightish">{t('shortcutsTitle')}</h2>
          </div>
          <button
            onClick={onClose}
            aria-label={t('close')}
            className="p-1.5 rounded-md hover:bg-cream-100 text-ink-500 text-lg leading-none"
          >
            ×
          </button>
        </div>
        <div className="px-5 py-4 max-h-[60vh] overflow-y-auto">
          {SHORTCUT_CATALOG.map((group) => (
            <section key={group.group} className="mb-5 last:mb-0">
              <div className="text-[10px] uppercase tracking-wider text-ink-400 font-medium mb-2">
                {t(`group.${group.group}`)}
              </div>
              <ul className="space-y-1.5">
                {group.items.map((it) => (
                  <li
                    key={it.descKey}
                    className="flex items-center justify-between gap-3 py-1.5 px-2 rounded-md hover:bg-cream-50"
                  >
                    <span className="text-sm text-ink-700">{t(`key.${it.descKey}`)}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      {it.keys.map((k, i) => (
                        <kbd
                          key={`${it.descKey}-${i}`}
                          className="px-2 py-0.5 text-[11px] font-mono bg-cream-100 border border-cream-400 rounded text-ink-700 shadow-soft"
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
        <div className="px-5 py-3 border-t border-cream-200 bg-cream-50/60 text-[11px] text-ink-500 flex items-center justify-between">
          <span>{t('hint')}</span>
          <a href="/help/shortcuts" className="text-claude-orange hover:text-claude-600 underline underline-offset-2">
            {t('openFullPage')} →
          </a>
        </div>
      </div>
    </div>
  );
}
