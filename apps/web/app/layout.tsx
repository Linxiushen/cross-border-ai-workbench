import type { Metadata } from 'next';
import './globals.css';
import { IntlProvider } from '@/i18n/provider';
import { ThemeProvider } from '@/components/theme-provider';
import { UTMTracker } from '@/components/utm-tracker';
import { FlagsProvider } from '@/lib/flags';
import { ToastProvider } from '@/components/ui/toast';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { AppearanceProvider } from '@/components/appearance-provider';
import { THEME_INITIALIZATION_SCRIPT } from '@/lib/themes';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'Neptune.AI · 跨境电商 AI 一站式平台',
    template: '%s · Neptune.AI',
  },
  description: '让全球生意变得更简单。一个对话框替代 30+ 跨境运营工具：AI 选品 · AI 作图 · Listing · 自动运营。',
  keywords: ['跨境电商', 'Amazon AI', 'AI 选品', 'AI 作图', 'Listing 生成', 'cross-border', 'agent'],
  openGraph: {
    title: 'Neptune.AI · 跨境电商 AI 一站式平台',
    description: '一个对话框替代 30+ 跨境工具。',
    url: SITE_URL,
    siteName: 'Neptune.AI',
    locale: 'zh_CN',
    type: 'website',
  },
  twitter: { card: 'summary_large_image', title: 'Neptune.AI' },
  robots: { index: true, follow: true },
  icons: { icon: [{ url: '/icon.svg', type: 'image/svg+xml' }] },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INITIALIZATION_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased bg-cream-100 text-ink-900">
        <AppearanceProvider>
          <ThemeProvider>
            <IntlProvider>
              <FlagsProvider>
                <ToastProvider>
                  <ConfirmProvider>
                    <UTMTracker />
                    {children}
                  </ConfirmProvider>
                </ToastProvider>
              </FlagsProvider>
            </IntlProvider>
          </ThemeProvider>
        </AppearanceProvider>
      </body>
    </html>
  );
}
