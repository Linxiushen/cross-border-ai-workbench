'use client';

import { createContext, useContext, useEffect, useState } from 'react';

interface Branding {
  brand: string;
  tagline?: string;
  logoUrl?: string;
  brandColor: string;
  brandColorDark: string;
  defaultLocale?: string;
  isDefault?: boolean;
}

const DEFAULT: Branding = {
  brand: 'Neptune.AI',
  tagline: '让全球生意，变得更简单。',
  brandColor: '#252229',
  brandColorDark: '#17151B',
};

const Ctx = createContext<Branding>(DEFAULT);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [branding, setBranding] = useState<Branding>(DEFAULT);

  useEffect(() => {
    // 1) try authenticated (tenant 自己的)
    const token = typeof window !== 'undefined' ? localStorage.getItem('neptune.access_token') : null;
    const mineP = token
      ? fetch('/api/v1/branding/mine', { headers: { Authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : null))
      : Promise.resolve(null);
    // 2) fallback: public (by host)
    const publicP = fetch('/api/v1/branding/public').then((r) => (r.ok ? r.json() : null));

    Promise.all([mineP, publicP]).then(([mine, pub]) => {
      const b = mine && !mine.isDefault ? mine : pub && !pub.isDefault ? pub : DEFAULT;
      setBranding({
        brand: b.brand ?? DEFAULT.brand,
        tagline: b.tagline ?? DEFAULT.tagline,
        logoUrl: b.logoUrl,
        brandColor: b.brandColor ?? DEFAULT.brandColor,
        brandColorDark: b.brandColorDark ?? b.brandColor ?? DEFAULT.brandColorDark,
        defaultLocale: b.defaultLocale,
      });
    }).catch(() => setBranding(DEFAULT));
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty('--brand-color', branding.brandColor);
    document.documentElement.style.setProperty('--brand-color-dark', branding.brandColorDark);
    document.title = `${branding.brand} · ${branding.tagline ?? ''}`;
  }, [branding]);

  return <Ctx.Provider value={branding}>{children}</Ctx.Provider>;
}

export function useThemeBranding() {
  return useContext(Ctx);
}
