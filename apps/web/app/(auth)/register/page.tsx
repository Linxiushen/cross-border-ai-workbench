'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api, setToken } from '@/lib/api';
import { friendlyError } from '@/lib/error-message';

export default function RegisterPage() {
  const router = useRouter();
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.register(email, password, displayName || undefined);
      setToken(res.accessToken, res.refreshToken);
      router.push('/chat');
    } catch (err: any) {
      setError(friendlyError(err, t('registerFailed')));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center px-6 bg-cream-100">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <Link href="/" className="inline-flex items-center gap-2">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
              <circle cx="12" cy="12" r="9" stroke="rgb(204,120,92)" strokeWidth="1.5" />
              <path d="M5 11.5C8 9 10 9 12 11.5C14 14 16 14 19 11.5" stroke="rgb(204,120,92)" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="12" cy="12" r="1.4" fill="rgb(204,120,92)" />
            </svg>
            <span className="font-serif text-xl">Neptune.AI</span>
          </Link>
        </div>
        <form onSubmit={onSubmit} className="bg-white border border-cream-400 rounded-2xl p-8 space-y-5">
          <div>
            <h1 className="font-serif text-2xl text-ink-900">{t('registerHint')}</h1>
            <p className="text-sm text-ink-500 mt-1">{t('registerSubtitle')}</p>
          </div>
          <fieldset disabled={loading} className="space-y-3 disabled:opacity-70">
            <label htmlFor="reg-name" className="sr-only">{t('displayName')}</label>
            <input
              id="reg-name" type="text" autoComplete="nickname" value={displayName} onChange={(e) => setDisplayName(e.target.value)}
              placeholder={t('displayName')}
              className="w-full px-4 py-3 bg-cream-50 border border-cream-400 rounded-lg text-ink-900 placeholder-ink-400 focus:outline-none focus:border-claude-500 focus:bg-white"
            />
            <label htmlFor="reg-email" className="sr-only">{t('email')}</label>
            <input
              id="reg-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder={t('email')} aria-invalid={!!error}
              className="w-full px-4 py-3 bg-cream-50 border border-cream-400 rounded-lg text-ink-900 placeholder-ink-400 focus:outline-none focus:border-claude-500 focus:bg-white"
            />
            <label htmlFor="reg-password" className="sr-only">{t('passwordHint')}</label>
            <input
              id="reg-password" type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder={t('passwordHint')} aria-invalid={!!error}
              className="w-full px-4 py-3 bg-cream-50 border border-cream-400 rounded-lg text-ink-900 placeholder-ink-400 focus:outline-none focus:border-claude-500 focus:bg-white"
            />
          </fieldset>
          {error && (
            <div role="alert" className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">
              {error}
            </div>
          )}
          <button
            type="submit" disabled={loading}
            className="w-full py-3 bg-ink-900 hover:bg-ink-800 disabled:bg-ink-400 disabled:cursor-not-allowed text-cream-50 rounded-lg font-medium transition-colors"
          >
            {loading ? t('creating') : t('register')}
          </button>
          <div className="text-sm text-center text-ink-500">
            {t('hasAccount')}<Link href="/login" className="text-claude-600 hover:text-claude-700">{t('login')}</Link>
          </div>
        </form>
      </div>
    </main>
  );
}
