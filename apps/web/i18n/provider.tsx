'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useEffect, useState } from 'react';
import { DEFAULT_LOCALE, detectBrowserLocale, Locale, setLocale } from './config';
import zhMessages from '@/messages/zh.json';
import enMessages from '@/messages/en.json';

const MESSAGES: Record<Locale, any> = { zh: zhMessages, en: enMessages };

const Ctx = {
  locale: DEFAULT_LOCALE as Locale,
  setLocale: (_l: Locale) => {},
};

export function IntlProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLoc] = useState<Locale>(DEFAULT_LOCALE);

  useEffect(() => {
    setLoc(detectBrowserLocale());
  }, []);

  const change = (l: Locale) => {
    setLocale(l);
    setLoc(l);
  };
  Ctx.locale = locale;
  Ctx.setLocale = change;

  return (
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="Asia/Shanghai">
      {children}
    </NextIntlClientProvider>
  );
}

export function useLocaleControl() {
  return { locale: Ctx.locale, setLocale: Ctx.setLocale };
}
