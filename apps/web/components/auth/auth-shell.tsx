'use client';

import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Bot, Box, Eye, EyeOff, Layers3, Network, ShieldCheck, Sparkles, Workflow } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useThemeBranding } from '@/components/theme-provider';

interface AuthShellProps {
  children: ReactNode;
  workspaceLabel: string;
  secureLabel: string;
}

export function AuthShell({ children, workspaceLabel, secureLabel }: AuthShellProps) {
  const branding = useThemeBranding();
  const english = useLocale().startsWith('en');
  const brandMark = (
    <Link href="/" className="inline-flex min-w-0 items-center gap-2.5 rounded-xl" aria-label={branding.brand}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] bg-ink-900 text-white shadow-soft">
        {branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={branding.logoUrl} alt="" className="h-6 w-6 object-contain" />
        ) : <Bot size={21} strokeWidth={1.8} aria-hidden="true" />}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-base font-semibold tracking-tight text-ink-900">{branding.brand}</span>
        <span className="mt-0.5 block text-[11px] text-ink-500">AI Workstation</span>
      </span>
    </Link>
  );

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-cream-200 px-3 py-4 text-ink-900 sm:p-7 lg:p-10">
      <div className="material-card grid w-full max-w-[1160px] overflow-hidden rounded-[32px] bg-white lg:min-h-[700px] lg:grid-cols-[0.95fr_1.05fr]">
        <aside className="tone-lavender relative hidden flex-col p-10 lg:flex xl:p-12">
          <div>{brandMark}</div>
          <div className="mt-14">
            <div className="mb-5 inline-flex items-center gap-1.5 rounded-full bg-white/65 px-3 py-1.5 text-[11px] font-medium text-ink-600">
              <Sparkles size={13} aria-hidden="true" />{english ? 'A space for your best work' : '一个空间，连接所有灵感'}
            </div>
            <h2 className="text-[36px] font-semibold leading-[1.3] tracking-tight text-ink-900">
              {english ? <>Less switching.<br />More creating.</> : <>让想法自然发生，<br />让工作有条不紊。</>}
            </h2>
            <p className="mt-4 max-w-sm text-sm leading-6 text-ink-600">
              {english ? 'Bring your models, agents and creative tools together in one considered workspace.' : '把模型、智能体与创作工具放在一起，留出更多空间，专注真正重要的事。'}
            </p>
          </div>
          <div className="mt-10 space-y-3" aria-hidden="true">
            <div className="material-card rounded-[20px] bg-white/90 p-4">
              <div className="flex items-center justify-between text-[11px] text-ink-500"><span>{english ? 'YOUR WORKSPACE' : '你的工作空间'}</span><Box size={15} /></div>
              <div className="mt-4 grid grid-cols-3 gap-2">
                {[
                  { icon: Bot, text: english ? 'Agents' : '智能体', tone: 'tone-lavender' },
                  { icon: Layers3, text: english ? 'Canvas' : '创作画布', tone: 'tone-butter' },
                  { icon: Network, text: english ? 'Models' : '模型连接', tone: 'tone-mint' },
                ].map(({ icon: Icon, text, tone }) => <div key={text} className={`${tone} flex flex-col items-start gap-4 rounded-[14px] p-3`}><Icon size={21} strokeWidth={1.6} /><span className="text-xs font-medium">{text}</span></div>)}
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-[18px] bg-white/60 p-4">
              <span className="tone-peach flex h-10 w-10 items-center justify-center rounded-[13px]"><Workflow size={19} strokeWidth={1.6} /></span>
              <div className="flex-1"><div className="text-sm font-medium">{english ? 'An idea. A clear next step.' : '从一个想法，到清晰的下一步。'}</div><div className="mt-1 text-[11px] text-ink-500">Connect · Create · Automate</div></div>
              <ArrowUpRight size={17} className="text-ink-500" />
            </div>
          </div>
          <p className="mt-auto pt-10 text-[11px] text-ink-500">{branding.brand} · Your everyday AI workspace</p>
        </aside>
        <section className="flex min-w-0 flex-col px-6 pb-7 pt-6 sm:px-12 sm:py-9 lg:px-14">
          <div className="flex items-center justify-between gap-3 lg:justify-end">
            <div className="lg:hidden">{brandMark}</div>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-cream-100 px-3 py-2 text-[11px] text-ink-500"><ShieldCheck size={13} aria-hidden="true" />{secureLabel}</span>
          </div>
          <div className="mx-auto flex w-full max-w-[360px] flex-1 flex-col justify-center py-12 lg:py-14">
            <span className="mb-5 text-[11px] font-medium uppercase tracking-[0.14em] text-ink-400">{workspaceLabel}</span>
            {children}
          </div>
          <p className="text-center text-[11px] leading-5 text-ink-400">{branding.brand} · Agent Studio</p>
        </section>
      </div>
    </main>
  );
}

interface AuthFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {
  label: string;
  helperText?: string;
  hasError?: boolean;
  endAdornment?: ReactNode;
}

export function AuthField({
  label,
  helperText,
  hasError = false,
  endAdornment,
  id,
  ...inputProps
}: AuthFieldProps) {
  const helperId = helperText && id ? `${id}-help` : undefined;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-ink-700">
        {label}
      </label>
      <div className="relative">
        <input
          {...inputProps}
          id={id}
          aria-invalid={hasError || undefined}
          aria-describedby={helperId}
          className={`material-inset h-12 w-full rounded-[14px] border bg-cream-100 px-4 text-sm text-ink-900 outline-none transition-[background-color,border-color,box-shadow] placeholder:text-ink-400 focus:bg-white focus:ring-2 focus:ring-ink-900/10 ${
            hasError
              ? 'border-red-300 focus:border-red-400 focus:ring-red-500/10'
              : 'border-cream-300 hover:border-ink-200 focus:border-ink-400'
          } ${endAdornment ? 'pr-11' : ''}`}
        />
        {endAdornment}
      </div>
      {helperText && (
        <p id={helperId} className="text-[11px] leading-4 text-ink-400">
          {helperText}
        </p>
      )}
    </div>
  );
}

interface AuthPasswordFieldProps extends Omit<AuthFieldProps, 'type' | 'endAdornment'> {
  showPasswordLabel: string;
  hidePasswordLabel: string;
}

export function AuthPasswordField({
  showPasswordLabel,
  hidePasswordLabel,
  ...fieldProps
}: AuthPasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const toggleLabel = visible ? hidePasswordLabel : showPasswordLabel;

  return (
    <AuthField
      {...fieldProps}
      type={visible ? 'text' : 'password'}
      endAdornment={(
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-[14px] text-ink-400 transition-colors hover:text-ink-700 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink-900/20 active:text-ink-900"
          aria-label={toggleLabel}
          title={toggleLabel}
        >
          {visible ? (
            <EyeOff size={16} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            <Eye size={16} strokeWidth={1.8} aria-hidden="true" />
          )}
        </button>
      )}
    />
  );
}
