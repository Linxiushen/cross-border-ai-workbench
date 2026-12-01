'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowRight, CircleAlert, LoaderCircle } from 'lucide-react';
import { AuthField, AuthPasswordField, AuthShell } from '@/components/auth/auth-shell';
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
      router.push('/workstation');
    } catch (err: any) {
      setError(friendlyError(err, t('registerFailed')));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell workspaceLabel={t('workspaceLabel')} secureLabel={t('secureAccess')}>
      <form onSubmit={onSubmit}>
        <div className="mb-6">
          <h1 className="text-[28px] font-semibold tracking-tight text-ink-900">{t('registerHint')}</h1>
          <p className="mt-2 text-sm leading-6 text-ink-500">{t('registerSubtitle')}</p>
        </div>

        <fieldset disabled={loading} className="space-y-4 disabled:opacity-70">
          <AuthField
            id="reg-name"
            type="text"
            autoComplete="nickname"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            label={t('displayName')}
          />
          <AuthField
            id="reg-email"
            type="email"
            required
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            label={t('email')}
            placeholder="name@company.com"
            hasError={!!error}
          />
          <AuthPasswordField
            id="reg-password"
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            label={t('password')}
            helperText={t('passwordRequirement')}
            hasError={!!error}
            showPasswordLabel={t('showPassword')}
            hidePasswordLabel={t('hidePassword')}
          />
        </fieldset>

        {error && (
          <div role="alert" className="mt-4 flex items-start gap-2 rounded-[14px] border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
            <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-ink-900 px-4 text-sm font-medium text-white shadow-soft transition-[background-color,box-shadow,transform] hover:bg-ink-800 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-ink-300 disabled:shadow-none disabled:active:scale-100"
        >
          {loading ? (
            <>
              <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
              {t('creating')}
            </>
          ) : (
            <>
              {t('register')}
              <ArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />
            </>
          )}
        </button>

        <div className="mt-6 border-t border-cream-300 pt-5 text-center text-sm text-ink-500">
          {t('hasAccount')}{' '}
          <Link href="/login" className="font-medium text-ink-900 underline decoration-ink-200 underline-offset-4 transition-colors hover:decoration-ink-700">
            {t('login')}
          </Link>
        </div>
      </form>
    </AuthShell>
  );
}
